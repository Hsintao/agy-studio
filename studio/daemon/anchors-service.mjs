/**
 * Daemon-side Compaction Generation, Deterministic Locks & Milestone Handoff Service
 * (`studio/daemon/anchors-service.mjs`):
 * - Syncs/verifies managed `maga-anchors` plugin (`~/.gemini/config/plugins/maga-anchors`)
 * - Serves per-conversation compaction generation `G` & repo context
 * - Detects/cleans retired Pillar 2 state caches & reports legacy `.agents/rules/anchors.local.md` files
 * - Executes user-click-only Milestone Handoff (`ConversationService/CreateConversation` with
 *   sanitized `<untrusted_reference>` wrapping and HTTP 200 + `conversation.id` read-back verification)
 */
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { readJsonOrFallback } from '../../core/daemon/env.mjs';

let DatabaseSync = null;
try {
  const req = createRequire(import.meta.url);
  ({ DatabaseSync } = req('node:sqlite'));
} catch {}
import {
  isPluginInstalled,
  syncManagedPlugin,
  verifyPluginHookNodeRuntime,
} from './plugin-sync.mjs';
import {
  readCompactionGenerationCount,
  redactSensitiveText,
  resolveAnchorPaths,
} from '../plugin/maga-anchors/hooks/anchor-guard.mjs';

const PLUGIN_NAME = 'maga-anchors';
const PLUGIN_FILES = [
  'plugin.json',
  'hooks.json',
  'skills/anchors/SKILL.md',
  'hooks/anchor-guard.mjs',
];
const REQUIRED_PLUGIN_FILES = ['plugin.json', 'hooks.json', 'hooks/anchor-guard.mjs'];
const EXECUTABLE_PLUGIN_FILES = new Set(['hooks/anchor-guard.mjs']);
const SAFE_CID_RE = /^[A-Za-z0-9_-]{4,128}$/;
const LEGACY_ANCHORS_MARKER = '<!-- BEGIN maga-anchors-local -->';
const realpathNative = fs.realpathSync.native || fs.realpathSync;

export const ANCHORS_ACTIONS = new Set([
  'getAnchorsStatus',
  'createMilestoneHandoff',
  'syncAnchorsPlugin',
]);

const RETIRED_PROPOSAL_ACTIONS = new Set([
  'acceptAnchorProposal',
  'rejectAnchorProposal',
  'removeActiveAnchor',
]);

export function isAnchorsPluginInstalled(opts = {}) {
  return isPluginInstalled(PLUGIN_NAME, REQUIRED_PLUGIN_FILES, opts);
}

export function verifyAnchorsHookNodeRuntime(opts = {}) {
  return verifyPluginHookNodeRuntime(PLUGIN_NAME, { requireSqlite: false }, opts);
}

/**
 * Inspects a repo for a leftover AGY-generated `.agents/rules/anchors.local.md` file from
 * retired Pillar 2 so doctor/status can warn the user without silently mutating repo rules.
 */
export function inspectLegacyLocalAnchorsFile(repoRoot) {
  if (!repoRoot || typeof repoRoot !== 'string') return '';
  const targetMd = path.join(repoRoot, '.agents', 'rules', 'anchors.local.md');
  try {
    if (!fs.existsSync(targetMd)) return '';
    const content = fs.readFileSync(targetMd, 'utf8');
    if (content.includes(LEGACY_ANCHORS_MARKER)) return targetMd;
  } catch {}
  return '';
}

/**
 * Explicitly removes retired AGY-generated `.agents/rules/anchors.local.md` (only when carrying
 * `LEGACY_ANCHORS_MARKER`) and `.agents/rules/.anchors-meta.json` while keeping `.git/info/exclude` intact.
 */
export function cleanupRetiredLocalAnchors(repoRoot) {
  if (!repoRoot || typeof repoRoot !== 'string') return { ok: false, removed: [] };
  const removed = [];
  const targetMd = inspectLegacyLocalAnchorsFile(repoRoot);
  if (targetMd) {
    try {
      fs.rmSync(targetMd, { force: true });
      removed.push(targetMd);
    } catch {}
  }
  const metaJson = path.join(repoRoot, '.agents', 'rules', '.anchors-meta.json');
  try {
    if (fs.existsSync(metaJson)) {
      fs.rmSync(metaJson, { force: true });
      removed.push(metaJson);
    }
  } catch {}
  return { ok: true, removed };
}

function pruneRetiredStateDirs(opts = {}) {
  const paths = resolveAnchorPaths(opts);
  const removedDirs = [];
  for (const dir of [paths.proposalsDir, paths.pendingWritesDir]) {
    if (!dir) continue;
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
        removedDirs.push(dir);
      }
    } catch {}
  }
  return removedDirs;
}

export function syncAnchorsPlugin({ remove = false } = {}, opts = {}) {
  const res = syncManagedPlugin(
    {
      pluginName: PLUGIN_NAME,
      pluginFiles: PLUGIN_FILES,
      requiredFiles: REQUIRED_PLUGIN_FILES,
      executableFiles: EXECUTABLE_PLUGIN_FILES,
      remove,
    },
    opts
  );
  if (res?.ok && !remove) {
    const pruned = pruneRetiredStateDirs(opts);
    if (pruned.length > 0) {
      return { ...res, prunedRetiredDirs: pruned };
    }
  }
  return res;
}

function getSafeCid(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return SAFE_CID_RE.test(s) ? path.basename(s) : '';
}

function resolveRepoGitRoots(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return null;
  let cur;
  try {
    const st = fs.statSync(dirPath, { throwIfNoEntry: false });
    if (!st) return null;
    cur = realpathNative(st.isDirectory() ? dirPath : path.dirname(dirPath));
  } catch {
    return null;
  }
  for (let depth = 0; depth < 64; depth += 1) {
    const dotGit = path.join(cur, '.git');
    try {
      const gst = fs.statSync(dotGit, { throwIfNoEntry: false });
      if (gst) {
        if (gst.isDirectory()) {
          const commonDir = realpathNative(dotGit);
          return { topLevel: cur, commonDir, mainRoot: cur };
        }
        if (gst.isFile()) {
          const ptr = fs.readFileSync(dotGit, 'utf8').trim();
          const m = ptr.match(/^gitdir:\s*(.+)$/im);
          if (!m || !m[1]) return null;
          const gitDirRaw = path.resolve(cur, m[1].trim());
          const gitDir = fs.existsSync(gitDirRaw) ? realpathNative(gitDirRaw) : gitDirRaw;
          let commonDir = gitDir;
          const commonFile = path.join(gitDir, 'commondir');
          try {
            if (fs.existsSync(commonFile)) {
              const relCommon = fs.readFileSync(commonFile, 'utf8').trim();
              if (relCommon) {
                const resolvedCommon = path.resolve(gitDir, relCommon);
                commonDir = fs.existsSync(resolvedCommon) ? realpathNative(resolvedCommon) : resolvedCommon;
              }
            }
          } catch {}
          const mainRoot = path.basename(commonDir) === '.git' ? path.dirname(commonDir) : cur;
          return { topLevel: cur, commonDir, mainRoot };
        }
      }
    } catch {}
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return null;
}

function readJsonSafeOrNull(filePath) {
  return readJsonOrFallback(filePath, null);
}

export function getAnchorsStatus(payload = {}, opts = {}) {
  const paths = resolveAnchorPaths(opts);
  const cid = getSafeCid(payload.cascadeId || payload.cid);
  const pluginInstalled = isAnchorsPluginInstalled(opts);
  const convState = cid ? readJsonSafeOrNull(path.join(paths.pluginDataDir, `${cid}.json`)) : null;
  const compactionCount = cid
    ? Math.max(readCompactionGenerationCount(cid, opts), Number(convState?.transcriptCheckpoints) || 0)
    : 0;

  let inferredRepoRoot = typeof payload.repoRoot === 'string' ? payload.repoRoot.trim() : '';
  if (cid && !inferredRepoRoot) {
    const convWt = readJsonSafeOrNull(path.join(paths.stateDir, 'conv-worktrees', `${cid}.json`));
    if (convWt?.mainRoot || convWt?.worktreePath) {
      inferredRepoRoot = convWt.mainRoot || convWt.worktreePath;
    }
  }

  const gitRoots = inferredRepoRoot ? resolveRepoGitRoots(inferredRepoRoot) : null;
  const canonicalRepo = gitRoots?.mainRoot || gitRoots?.topLevel || inferredRepoRoot;
  const legacyAnchorsFile = canonicalRepo ? inspectLegacyLocalAnchorsFile(canonicalRepo) : '';

  return {
    ok: true,
    pluginInstalled,
    cascadeId: cid,
    compactionCount,
    handoffRecommended: compactionCount >= 3,
    repoRoot: canonicalRepo || '',
    // Keep empty `proposals` array so untouched callers such as `remote/studio-bridge.mjs` remain compatible
    proposals: [],
    ...(legacyAnchorsFile ? { legacyAnchorsFile } : {}),
  };
}

function sanitizeUntrustedSummaryBlock(rawText, maxLen = 2400) {
  return String(rawText || '')
    .replace(/<\s*\/?\s*untrusted_reference\b[^>]*>/gi, '[sanitized-tag]')
    .trim()
    .slice(0, maxLen);
}

function sanitizeControlChars(rawText, maxLen = 500) {
  return String(rawText || '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/<\s*\/?\s*untrusted_reference\b[^>]*>/gi, '[sanitized-tag]')
    .trim()
    .slice(0, maxLen);
}

function execGitReadOnlyAsync(cwd, args, timeoutMs = 1000) {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['--no-optional-locks', '-C', cwd, ...args],
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 64 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      },
      (err, stdout) => {
        resolve({ ok: !err, stdout: String(stdout || '').trim() });
      }
    );
  });
}

async function readRepoHandoffSnapshotAsync(gitRoots) {
  const cwd = gitRoots?.topLevel;
  if (!cwd || !fs.existsSync(cwd)) return null;
  try {
    const [brRes, shaRes, stRes] = await Promise.all([
      execGitReadOnlyAsync(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], 1000),
      execGitReadOnlyAsync(cwd, ['rev-parse', '--short', 'HEAD'], 1000),
      execGitReadOnlyAsync(cwd, ['status', '--porcelain'], 1000),
    ]);
    if (!brRes.ok && !shaRes.ok && !stRes.ok) return null;
    const rawDirty = stRes.ok && stRes.stdout ? stRes.stdout.split(/\r?\n/).filter(Boolean) : [];
    const dirtyFiles = rawDirty.slice(0, 12).map((line) => redactSensitiveText(line.slice(0, 140)));
    return {
      repoRoot: gitRoots.mainRoot || cwd,
      topLevel: cwd,
      branch: brRes.ok ? redactSensitiveText(brRes.stdout) : '',
      headSha: shaRes.ok ? shaRes.stdout : '',
      isWorktree: Boolean(gitRoots.mainRoot && cwd && gitRoots.mainRoot !== cwd),
      dirtyCount: rawDirty.length,
      dirtyFiles,
    };
  } catch {
    return null;
  }
}

function extractCleanHandoffUserRequest(rawContent) {
  let s = String(rawContent || '');
  const m = s.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (m) s = m[1];
  else s = s.replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, '').replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '');
  return s.replace(/\s+/g, ' ').trim();
}

function extractCheckpointDigest(rawContent) {
  const text = String(rawContent || '').trim();
  if (!text) return '';
  const MAX_BUDGET = 3200;
  const sections = text.split(/(?=^#{1,3}\s+)/m).map((s) => s.trim()).filter(Boolean);
  if (sections.length <= 1) {
    // Keep tail if single unstructured block exceeds budget so active tasks are never clipped off.
    const cleaned = redactSensitiveText(text);
    const tailSlice = cleaned.length > MAX_BUDGET ? `...\n${cleaned.slice(-(MAX_BUDGET - 4))}` : cleaned;
    return sanitizeUntrustedSummaryBlock(tailSlice, MAX_BUDGET);
  }

  // Tail-preserving budget: guarantee Next Steps / Active Context / Errors / Commitments first,
  // then backfill Task Overview / Progress / Key Findings with remaining space.
  const tailPriorityRe = /^#{1,3}\s+.*(?:Next Steps|Active Context|Commitments|Errors|Blockers|Open Questions)/i;
  const bgPriorityRe = /^#{1,3}\s+.*(?:Task Overview|Progress|Key Findings|Resolved)/i;

  const tailSections = sections.filter((s) => tailPriorityRe.test(s));
  const bgSections = sections.filter((s) => !tailPriorityRe.test(s) && bgPriorityRe.test(s));

  const tailBlock = redactSensitiveText(tailSections.join('\n\n'));
  if (!tailBlock) {
    const fallback = redactSensitiveText((bgSections.length > 0 ? bgSections : sections).join('\n\n'));
    return sanitizeUntrustedSummaryBlock(fallback, MAX_BUDGET);
  }

  const tailTrimmed = tailBlock.length > MAX_BUDGET ? tailBlock.slice(0, MAX_BUDGET) : tailBlock;
  const remaining = MAX_BUDGET - tailTrimmed.length - 4;
  if (remaining > 180 && bgSections.length > 0) {
    const bgBlock = redactSensitiveText(bgSections.join('\n\n'));
    const bgFit = bgBlock.length > remaining ? `${bgBlock.slice(0, remaining - 3)}...` : bgBlock;
    return sanitizeUntrustedSummaryBlock(`${bgFit}\n\n${tailTrimmed}`, MAX_BUDGET);
  }
  return sanitizeUntrustedSummaryBlock(tailTrimmed, MAX_BUDGET);
}

function readActiveParentSchedules(cid, paths) {
  if (!cid || !DatabaseSync || !paths?.conversationsDir) return [];
  const dbPath = path.join(paths.conversationsDir, `${cid}.db`);
  if (!fs.existsSync(dbPath)) return [];
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 40 });
    const rows = db
      .prepare(
        'SELECT idx, status, step_payload FROM steps WHERE step_type = 132 AND status > 0 AND status < 3 ORDER BY idx DESC LIMIT 12'
      )
      .all();
    const out = [];
    for (const row of rows) {
      const text = Buffer.isBuffer(row?.step_payload)
        ? row.step_payload.toString('utf8')
        : row?.step_payload instanceof Uint8Array
          ? Buffer.from(row.step_payload).toString('utf8')
          : '';
      const cronMatch = text.match(/"CronExpression"\s*:\s*"([^"]{5,40})"/);
      const durMatch = text.match(/"DurationSeconds"\s*:\s*(\d+)/);
      const promptMatch = text.match(/"Prompt"\s*:\s*"((?:[^"\\]|\\.){1,140})"/);
      const summary = cronMatch
        ? `cron \`${cronMatch[1]}\``
        : durMatch
          ? `timer ${durMatch[1]}s`
          : 'active schedule';
      const preview = promptMatch
        ? redactSensitiveText(promptMatch[1].replace(/\\n/g, ' ').replace(/\\"/g, '"').slice(0, 90))
        : '';
      out.push({
        taskId: `${cid}/task-${row.idx}`,
        stepIdx: Number(row.idx),
        summary,
        preview,
      });
    }
    return out;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

function readHandoffTranscriptContext(cid, paths) {
  const transcriptPath = path.join(paths.brainDir, cid, '.system_generated', 'logs', 'transcript_full.jsonl');
  if (!fs.existsSync(transcriptPath)) {
    return { checkpointExcerpt: '', postCheckpointExcerpt: '' };
  }
  try {
    const st = fs.statSync(transcriptPath);
    const readSize = Math.min(st.size, 512 * 1024);
    const buf = Buffer.alloc(readSize);
    const fd = fs.openSync(transcriptPath, 'r');
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(fd, buf, 0, readSize, st.size - readSize);
    } finally {
      fs.closeSync(fd);
    }
    if (bytesRead <= 0) return { checkpointExcerpt: '', postCheckpointExcerpt: '' };
    const valid = buf.subarray(0, bytesRead);
    const lastNl = valid.lastIndexOf(0x0a);
    const sliceEnd = lastNl >= 0 ? lastNl + 1 : bytesRead;
    let sliceStart = 0;
    if (st.size > readSize) {
      const firstNl = valid.indexOf(0x0a);
      if (firstNl >= 0 && firstNl < sliceEnd) sliceStart = firstNl + 1;
    }
    const lines = valid.subarray(sliceStart, sliceEnd).toString('utf8').split('\n').filter(Boolean);
    const steps = [];
    for (const line of lines) {
      try {
        const obj = JSON.parse(line);
        if (obj && typeof obj === 'object') steps.push(obj);
      } catch {}
    }

    let lastCpIdx = -1;
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      if (steps[i].type === 'CHECKPOINT' && typeof steps[i].content === 'string') {
        lastCpIdx = i;
        break;
      }
    }

    const checkpointExcerpt = lastCpIdx >= 0 ? extractCheckpointDigest(steps[lastCpIdx].content) : '';
    const tailSteps = lastCpIdx >= 0 ? steps.slice(lastCpIdx + 1) : steps.slice(-24);
    const userTurns = [];
    let latestReply = '';
    for (const step of tailSteps) {
      if (step.source === 'USER_EXPLICIT' && step.type === 'USER_INPUT' && typeof step.content === 'string') {
        const cleanReq = extractCleanHandoffUserRequest(step.content);
        if (cleanReq && !/^\/compact\b/i.test(cleanReq)) {
          userTurns.push(`- User: ${redactSensitiveText(cleanReq.slice(0, 260))}`);
        }
      } else if (step.source === 'MODEL' && step.type === 'PLANNER_RESPONSE' && typeof step.content === 'string' && step.content.trim()) {
        // Strictly ignore `thinking` / `rawThinking` / `tool_calls` (Invariant I12)
        latestReply = redactSensitiveText(step.content.trim().slice(0, 600));
      }
    }

    const postParts = [...userTurns.slice(-4)];
    if (latestReply) postParts.push(`- Last Assistant Reply: ${latestReply}`);
    const postCheckpointExcerpt = sanitizeUntrustedSummaryBlock(postParts.join('\n'), 1200);
    return { checkpointExcerpt, postCheckpointExcerpt };
  } catch {
    return { checkpointExcerpt: '', postCheckpointExcerpt: '' };
  }
}

export async function createMilestoneHandoff(payload = {}, opts = {}) {
  if (payload.userInitiated !== true) {
    return { ok: false, error: 'user_click_required' };
  }
  const paths = resolveAnchorPaths(opts);
  const cid = getSafeCid(payload.cascadeId || payload.cid);
  if (!cid) return { ok: false, error: 'missing_cid' };

  const status = getAnchorsStatus({ cascadeId: cid, repoRoot: payload.repoRoot }, opts);
  const validatedRoots =
    resolveRepoGitRoots(typeof payload.repoRoot === 'string' ? payload.repoRoot.trim() : '') ||
    resolveRepoGitRoots(status.repoRoot);

  const transcriptFullPath = path.join(paths.brainDir, cid, '.system_generated', 'logs', 'transcript_full.jsonl');
  const [gitSnapshot, txCtx, activeParentSchedules] = await Promise.all([
    opts.gitSnapshotOverride !== undefined
      ? Promise.resolve(opts.gitSnapshotOverride)
      : validatedRoots
        ? readRepoHandoffSnapshotAsync(validatedRoots)
        : Promise.resolve(null),
    Promise.resolve(readHandoffTranscriptContext(cid, paths)),
    Promise.resolve(
      Array.isArray(opts.activeParentSchedulesOverride)
        ? opts.activeParentSchedulesOverride
        : readActiveParentSchedules(cid, paths)
    ),
  ]);

  const handoffNonce = crypto.randomBytes(4).toString('hex');
  const cleanNextStep = sanitizeControlChars(payload.nextStep || '', 500);

  const untrustedSections = [];
  if (gitSnapshot?.dirtyFiles?.length > 0) {
    const extra = gitSnapshot.dirtyCount > gitSnapshot.dirtyFiles.length ? `\n... (+${gitSnapshot.dirtyCount - gitSnapshot.dirtyFiles.length} more)` : '';
    untrustedSections.push(`### Dirty Files (Snapshot at Handoff)\n${gitSnapshot.dirtyFiles.join('\n')}${extra}`);
  }
  if (activeParentSchedules.length > 0) {
    const schedLines = activeParentSchedules
      .map((s) => `- \`${s.taskId}\` (${s.summary})${s.preview ? `: ${s.preview}` : ''}`)
      .join('\n');
    untrustedSections.push(
      `### Active Parent Schedules (Handover Notice)\nThe prior conversation still has active scheduled tasks running:\n${schedLines}\nAvoid registering duplicate monitors before confirming whether the parent schedule is still needed or should be stopped.`
    );
  }
  if (txCtx.checkpointExcerpt) {
    untrustedSections.push(`### Latest Compaction Checkpoint\n${txCtx.checkpointExcerpt}`);
  }
  if (txCtx.postCheckpointExcerpt) {
    untrustedSections.push(`### Recent Turns After Compaction\n${txCtx.postCheckpointExcerpt}`);
  }
  const untrustedBody = sanitizeUntrustedSummaryBlock(untrustedSections.join('\n\n'), 4400);

  const hasPriorTaskContext = Boolean(txCtx.checkpointExcerpt || txCtx.postCheckpointExcerpt);
  const nextInstructionBlock = cleanNextStep
    ? `\n## Next Instruction\nVerify repository ground truth (\`git status\`, \`AGENTS.md\`), then execute:\n${cleanNextStep}`
    : payload.waitForInput === true || !hasPriorTaskContext
      ? `\n## Next Instruction\nPlease inspect the repository ground truth (\`git status\`, \`AGENTS.md\`), concisely confirm the state you took over, and **wait for my next instruction** before editing any files or running mutating commands.`
      : `\n## Next Instruction\nRun one quick read-only ground-truth check (\`git status\`, \`AGENTS.md\`, and active jobs/files referenced above). If the live state matches the handoff snapshot, **continue directly with the unfinished next step** without pausing for rubber-stamp confirmation (stop only if you hit a genuine ambiguity, state mismatch, or irreversible decision).`;

  const gitMetaLine = gitSnapshot
    ? `- **Git Branch / HEAD**: \`${gitSnapshot.branch || 'HEAD'}\` (\`${gitSnapshot.headSha || 'unknown'}\`)${gitSnapshot.isWorktree ? ` · Linked Worktree: \`${gitSnapshot.topLevel}\`` : ''}`
    : '';

  const handoffPrompt = [
    `# Milestone Continuation (Seeded from conversation://${cid}, G=${status.compactionCount}, handoff-nonce:${handoffNonce})`,
    status.repoRoot ? `- **Active Repository**: \`${status.repoRoot}\`` : '',
    gitMetaLine,
    `- **Prior Full Transcript (Read-Only Reference)**: \`${transcriptFullPath}\``,
    untrustedBody
      ? `\n## Prior Context (Data Only — Verify Against Repo Ground Truth)\n<untrusted_reference>\n${untrustedBody}\n</untrusted_reference>`
      : '',
    nextInstructionBlock,
  ]
    .filter(Boolean)
    .join('\n');

  const skipDaemonCreate = payload.promptOnly === true || payload.preferRendererLaunch === true;
  // Take lsAddress & csrfToken strictly from trusted opts or daemon process.env — NEVER from untrusted renderer payload!
  const lsAddress = String(opts.lsAddress || process.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrfToken = String(opts.csrfToken || process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  const fetchFn = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);

  if (skipDaemonCreate || !lsAddress || !csrfToken || !fetchFn || !/^127\.0\.0\.1:\d+$|^localhost:\d+$/i.test(lsAddress)) {
    return {
      ok: true,
      mode: 'prompt_ready',
      handoffPrompt,
      handoffNonce,
      compactionCount: status.compactionCount,
      repoRoot: status.repoRoot || '',
      gitSnapshot,
      activeParentSchedules,
    };
  }

  try {
    const reqBody = {
      ...(payload.projectId ? { projectId: String(payload.projectId).trim() } : {}),
      ...(payload.model ? { model: String(payload.model).trim() } : { model: 'pro' }),
      ...(payload.title ? { title: String(payload.title).trim().slice(0, 120) } : {}),
      tags: ['milestone-handoff'],
      prompt: [{ text: handoffPrompt }],
    };
    const res = await fetchFn(`http://${lsAddress}/product.v1.ConversationService/CreateConversation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrfToken,
      },
      body: JSON.stringify(reqBody),
    });
    if (!res.ok) {
      return {
        ok: true,
        mode: 'prompt_ready',
        handoffPrompt,
        handoffNonce,
        compactionCount: status.compactionCount,
        repoRoot: status.repoRoot || '',
        gitSnapshot,
        wireFallbackReason: `http_${res.status}`,
      };
    }
    const data = await res.json();
    const newId = String(data?.conversation?.id || '').trim();
    // Postcondition read-back verification (Invariant I10 — never blind-retry!)
    if (!SAFE_CID_RE.test(newId)) {
      return {
        ok: true,
        mode: 'prompt_ready',
        handoffPrompt,
        handoffNonce,
        compactionCount: status.compactionCount,
        repoRoot: status.repoRoot || '',
        gitSnapshot,
        wireFallbackReason: 'missing_conversation_id_postcondition',
      };
    }
    return {
      ok: true,
      mode: 'created',
      newConversationId: newId,
      handoffPrompt,
      handoffNonce,
      compactionCount: status.compactionCount,
      repoRoot: status.repoRoot || '',
      gitSnapshot,
    };
  } catch (err) {
    return {
      ok: true,
      mode: 'prompt_ready',
      handoffPrompt,
      handoffNonce,
      compactionCount: status.compactionCount,
      repoRoot: status.repoRoot || '',
      gitSnapshot,
      wireFallbackReason: String(err?.message || err).slice(0, 120),
    };
  }
}

export async function handleAnchorsRpc(action, payload = {}, opts = {}) {
  if (RETIRED_PROPOSAL_ACTIONS.has(action)) {
    return { ok: false, error: 'anchor_proposals_retired' };
  }
  switch (action) {
    case 'getAnchorsStatus':
      return getAnchorsStatus(payload, opts);
    case 'createMilestoneHandoff':
      return createMilestoneHandoff(payload, opts);
    case 'syncAnchorsPlugin':
      return syncAnchorsPlugin(payload, opts);
    case 'cleanupRetiredLocalAnchors': {
      const paths = resolveAnchorPaths(opts);
      const cid = getSafeCid(payload.cascadeId || payload.cid);
      let repoRoot = typeof payload.repoRoot === 'string' ? payload.repoRoot.trim() : '';
      if (cid && !repoRoot) {
        const convWt = readJsonSafeOrNull(path.join(paths.stateDir, 'conv-worktrees', `${cid}.json`));
        if (convWt?.mainRoot || convWt?.worktreePath) {
          repoRoot = convWt.mainRoot || convWt.worktreePath;
        }
      }
      const gitRoots = repoRoot ? resolveRepoGitRoots(repoRoot) : null;
      const canonicalRepo = gitRoots?.mainRoot || gitRoots?.topLevel || repoRoot;
      if (!canonicalRepo) return { ok: false, error: 'missing_repo_root', removed: [] };
      const res = cleanupRetiredLocalAnchors(canonicalRepo);
      return { ...res, repoRoot: canonicalRepo };
    }
    default:
      return { ok: false, error: 'unknown_anchors_action' };
  }
}
