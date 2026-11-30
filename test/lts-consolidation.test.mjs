/**
 * AGY Studio v2.1.0 LTS Consolidation Regressions:
 *  - Host-drift tripwire, safe mode & one-switch `off`/`on` persistence (hermetic)
 *  - Daemon `prefs-bundle` & `auto-compact-runner` pause/safe-mode gating (hermetic)
 *  - Canonical `studio/daemon/lib/proto-wire.mjs` + standalone plugin hook drift guard
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const contractsMod = await import(pathToFileURL(path.join(REPO, 'studio', 'host', 'contracts.mjs')).href);
const tripwireMod = await import(pathToFileURL(path.join(REPO, 'studio', 'daemon', 'host-tripwire.mjs')).href);
const protoMod = await import(pathToFileURL(path.join(REPO, 'studio', 'daemon', 'lib', 'proto-wire.mjs')).href);
const acRunnerMod = await import(pathToFileURL(path.join(REPO, 'studio', 'daemon', 'auto-compact-runner.mjs')).href);

function encodeVarint(n) {
  const bytes = [];
  let v = BigInt(n);
  while (v >= 0x80n) {
    bytes.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function encodeField(fieldNo, wireType, payload) {
  const tag = encodeVarint((BigInt(fieldNo) << 3n) | BigInt(wireType));
  if (wireType === 0) return Buffer.concat([tag, encodeVarint(payload)]);
  if (wireType === 2) {
    const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
    return Buffer.concat([tag, encodeVarint(body.length), body]);
  }
  return Buffer.concat([tag, Buffer.from(payload)]);
}

function normalizeProtoMap(map) {
  const out = {};
  for (const [k, v] of [...map.entries()].sort((a, b) => a[0] - b[0])) {
    out[k] = v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v;
  }
  return out;
}

function extractStandaloneProtoDecoder(relPath) {
  const src = fs.readFileSync(path.join(REPO, relPath), 'utf8');
  const m = src.match(/function parseProtoFields\(buf\) \{[\s\S]*?\n\}/);
  assert.ok(m, `${relPath} must contain standalone parseProtoFields(buf)`);
  return new Function(`"use strict"; ${m[0]}; return parseProtoFields;`)();
}

test('Track A: host version helpers, pause/safe-mode toggle, and host-drift tripwire', async () => {
  assert.equal(contractsMod.VERIFIED_HOST_BASELINES.latestVerifiedVersion, '2.36.0');
  assert.equal(contractsMod.compareHostVersions('2.36.0', '2.36.0'), 0);
  assert.equal(contractsMod.compareHostVersions('2.37.0', '2.36.0'), 1);
  assert.equal(contractsMod.compareHostVersions('2.36.1', '2.36.0'), 1);
  assert.equal(contractsMod.compareHostVersions('2.35.9', '2.36.0'), -1);
  assert.equal(contractsMod.compareHostVersions('unknown', '2.36.0'), null);

  assert.equal(contractsMod.isHostVersionAboveBaseline('2.36.0', '2.36.0'), false);
  assert.equal(contractsMod.isHostVersionAboveBaseline('2.36.1', '2.36.0'), true);
  assert.equal(contractsMod.isHostVersionAboveBaseline('2.37.0', '2.36.0'), true);
  assert.equal(contractsMod.isHostVersionAboveBaseline('unknown', '2.36.0'), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maga-lts-tripwire-'));
  const optsFile = path.join(tmpDir, 'daemon-options.json');
  try {
    // Preserve unrelated options across pause/resume/safe-mode transitions
    fs.writeFileSync(optsFile, JSON.stringify({ autoRelaunch: false }, null, 2));

    const offRes = tripwireMod.setPausedState(true, { optionsFile: optsFile, now: 1000 });
    assert.equal(offRes.paused, true);
    assert.equal(JSON.parse(fs.readFileSync(optsFile, 'utf8')).autoRelaunch, false);

    // Within baseline -> no-op without calling probeFn
    let probeCalls = 0;
    const within = await tripwireMod.runHostDriftTripwire({
      optionsFile: optsFile,
      baselineVersion: '2.36.0',
      detectHostVersionFn: async () => '2.36.0',
      probeFn: async () => {
        probeCalls += 1;
        return { ok: true };
      },
    });
    assert.equal(within.action, 'within_baseline');
    assert.equal(probeCalls, 0);

    // Above baseline while offline -> defers without engaging safeMode
    const offline = await tripwireMod.runHostDriftTripwire({
      optionsFile: optsFile,
      baselineVersion: '2.36.0',
      detectHostVersionFn: async () => '2.37.0',
      probeFn: async () => ({
        ok: false,
        cdpStatus: 'unreachable',
        summary: { sqliteStatus: 'pass' },
        results: [{ id: 'dom.composer_input_box', status: 'fail' }],
      }),
    });
    assert.equal(offline.action, 'deferred_host_offline');
    assert.equal(tripwireMod.readDaemonControlState(optsFile).safeMode, null);

    // Above baseline and passes probe -> caches lastVerifiedHostCheck and skips repeat probe
    const verified = await tripwireMod.runHostDriftTripwire({
      optionsFile: optsFile,
      baselineVersion: '2.36.0',
      detectHostVersionFn: async () => '2.37.0',
      probeFn: async () => ({
        ok: true,
        status: 'verified',
        hostVersion: '2.37.0',
        cdpStatus: 'connected',
        summary: { sqliteStatus: 'pass' },
      }),
      now: 2000,
    });
    assert.equal(verified.action, 'verified_newer_host');
    const cached = await tripwireMod.runHostDriftTripwire({
      optionsFile: optsFile,
      baselineVersion: '2.36.0',
      detectHostVersionFn: async () => '2.37.0',
      probeFn: async () => {
        throw new Error('should not re-probe verified version');
      },
    });
    assert.equal(cached.action, 'already_verified');

    // Newer host (2.38.0) breaks critical contract while CDP connected -> engages safeMode
    const broken = await tripwireMod.runHostDriftTripwire({
      optionsFile: optsFile,
      baselineVersion: '2.36.0',
      detectHostVersionFn: async () => '2.38.0',
      probeFn: async () => ({
        ok: false,
        status: 'broken',
        hostVersion: '2.38.0',
        cdpStatus: 'connected',
        summary: { sqliteStatus: 'pass' },
        results: [
          { id: 'dom.composer_input_box', status: 'fail' },
          { id: 'fiber.react_root_attachment', status: 'pass' },
        ],
      }),
      now: 3000,
    });
    assert.equal(broken.ok, false);
    assert.equal(broken.action, 'safe_mode_engaged');
    assert.deepEqual(broken.failedContracts, ['dom.composer_input_box']);
    const ctrl = tripwireMod.readDaemonControlState(optsFile);
    assert.equal(ctrl.safeMode?.active, true);
    assert.equal(ctrl.safeMode?.hostVersion, '2.38.0');

    // `on` clears both paused and safeMode while preserving autoRelaunch
    const onRes = tripwireMod.setPausedState(false, { optionsFile: optsFile, now: 4000 });
    assert.equal(onRes.paused, false);
    assert.equal(onRes.safeMode, null);
    const saved = JSON.parse(fs.readFileSync(optsFile, 'utf8'));
    assert.equal(saved.autoRelaunch, false);
    assert.equal(saved.paused, false);
    assert.equal(saved.safeMode, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Track A: auto-compact-runner and prefs-bundle respect paused & safeMode hermetically', async () => {
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'maga-lts-state-'));
  try {
    const reqDir = path.join(tmpState, 'auto-compact-requests');
    fs.mkdirSync(reqDir, { recursive: true });
    fs.writeFileSync(
      path.join(tmpState, 'studio-prefs.json'),
      JSON.stringify({ schema: 2, autoCompactMode: 'auto' })
    );
    fs.writeFileSync(
      path.join(tmpState, 'daemon-options.json'),
      JSON.stringify({ safeMode: { active: true, reason: 'host_contract_drift' } })
    );

    let dispatched = 0;
    const runner = acRunnerMod.createAutoCompactRunner({
      stateDir: tmpState,
      requestsDir: reqDir,
      dispatchCompact: async () => {
        dispatched += 1;
        return { ok: true };
      },
    });
    const sweepSafe = await runner.sweep();
    assert.equal(sweepSafe.skipped, true);
    assert.equal(sweepSafe.reason, 'safe_mode');
    assert.equal(dispatched, 0);

    fs.writeFileSync(path.join(tmpState, 'daemon-options.json'), JSON.stringify({ paused: true }));
    const sweepPaused = await runner.sweep();
    assert.equal(sweepPaused.skipped, true);
    assert.equal(sweepPaused.reason, 'paused');

    // Verify prefs-bundle sets activeConfig.enabled=false and safeModeActive=true in an isolated ANTI_CLAUDE_STATE_DIR
    const userDir = path.join(tmpState, 'user');
    fs.mkdirSync(userDir, { recursive: true });
    fs.writeFileSync(path.join(userDir, 'config.json'), JSON.stringify({ enabled: true }));
    fs.writeFileSync(path.join(userDir, 'custom.css'), '');
    fs.writeFileSync(path.join(userDir, 'custom.js'), '');
    fs.writeFileSync(path.join(userDir, 'i18n.override.json'), '{}');
    fs.writeFileSync(
      path.join(tmpState, 'daemon-options.json'),
      JSON.stringify({ paused: false, safeMode: { active: true, reason: 'test' } })
    );

    const prefsProbeOut = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { rebuildBundleIfNeeded, getActiveConfig } from ${JSON.stringify(
          pathToFileURL(path.join(REPO, 'core', 'daemon', 'prefs-bundle.mjs')).href
        )};
         rebuildBundleIfNeeded();
         console.log(JSON.stringify(getActiveConfig()));`,
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, ANTI_CLAUDE_STATE_DIR: tmpState },
      }
    );
    const activeCfg = JSON.parse(prefsProbeOut.trim().split('\n').pop());
    assert.equal(activeCfg.enabled, false);
    assert.equal(activeCfg.safeModeActive, true);
    assert.equal(activeCfg.paused, false);
  } finally {
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

test('Track B: canonical proto-wire decoder matches standalone plugin hooks (drift guard)', () => {
  const nestedSub = encodeField(2, 2, 'read_file');
  const goldenBuf = Buffer.concat([
    encodeField(1, 0, 42),
    encodeField(2, 0, 123456),
    encodeField(3, 0, (1n << 55n) + 7n),
    encodeField(4, 1, Buffer.alloc(8, 0xaa)),
    encodeField(5, 2, 'parent-cid-1234'),
    encodeField(6, 2, nestedSub),
    encodeField(7, 5, Buffer.alloc(4, 0x55)),
    encodeField(8, 0, 10),
    encodeField(8, 0, 20),
  ]);

  const multi = protoMod.parseProtoFields(goldenBuf);
  assert.deepEqual(multi.get(8), [10, 20]);
  assert.equal(protoMod.readUtf8(multi.get(5)?.[0]), 'parent-cid-1234');
  assert.equal(protoMod.getSafeCid('  conv-123_abc.def '), 'conv-123_abc.def');
  assert.equal(protoMod.getSafeCid('../bad'), '');

  // Truncated wireType 1 / 2 / 5 buffers must never throw or overshoot
  const truncatedCases = [
    Buffer.alloc(0),
    Buffer.concat([encodeVarint((1 << 3) | 1), Buffer.from([1, 2, 3])]),
    Buffer.concat([encodeVarint((2 << 3) | 5), Buffer.from([1, 2])]),
    Buffer.concat([encodeVarint((3 << 3) | 2), encodeVarint(999), Buffer.from('short')]),
    Buffer.concat([goldenBuf, encodeVarint((9 << 3) | 1), Buffer.from([0x11, 0x22])]),
  ];

  const anchorParse = extractStandaloneProtoDecoder('studio/plugin/maga-anchors/hooks/anchor-guard.mjs');
  const gateParse = extractStandaloneProtoDecoder('studio/plugin/maga-opus-gate/hooks/gate-check.mjs');

  for (const buf of [goldenBuf, ...truncatedCases]) {
    const canonical = normalizeProtoMap(protoMod.parseProtoFieldsLast(buf));
    assert.deepEqual(normalizeProtoMap(anchorParse(buf)), canonical, 'anchor-guard parseProtoFields drifted');
    assert.deepEqual(normalizeProtoMap(gateParse(buf)), canonical, 'gate-check parseProtoFields drifted');
  }
});
