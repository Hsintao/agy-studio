#!/usr/bin/env node
/**
 * Universal AGY Studio Adaptive Governance CLI (`~/.gemini/config/plugins/maga-git-workflow/bin/gov.mjs`).
 * Domain-agnostic onboarding, neighborhood probe, counterfactual replay, atomic apply & rollback.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  inferRepoProfileFromMode,
  isValidProjectArchetype,
  resolveEffectiveProfileForEntry,
  sanitizeExcludeList,
  sanitizeLocalOnlyPaths,
  sanitizeProjectGates,
  sanitizeProjectTraits,
} from '../lib/repo-profile.mjs';
import {
  appendRepoGovernanceSnapshotUnlocked,
  getSnapshotsFilePath,
  rollbackRepoGovernancePolicy,
} from '../lib/governance-snapshots.mjs';
import {
  getRealPathPreserveCase,
  normalizePolicyKey,
  resolveCommonGitDirAsync,
  withFileLock,
  writeAtomicUtf8,
} from '../lib/worktree-core.mjs';
import {
  composeGovernanceRecommendation,
  inferPassiveUserPrior,
  probeProjectNeighborhood,
  readUserGovernancePersona,
  writeUserGovernancePersona,
} from '../lib/governance-probe.mjs';
import { runCounterfactualReplay } from '../lib/governance-replay.mjs';

const VALID_MODES = new Set(['observe', 'protect-main', 'worktree-only']);
const LOCK_STALE_MS = 5000;

function parseArgs(argv) {
  const positional = [];
  const flags = new Map();
  const valueFlags = new Set([
    '--dir',
    '--intent',
    '--mode',
    '--profile',
    '--archetype',
    '--traits',
    '--gates',
    '--local-only',
    '--sanitize-exclude',
    '--reason',
    '--team',
    '--max-sessions',
    '--cids',
    '--set',
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const tok = String(argv[i] || '');
    if (tok === '--json' || tok === '--show' || tok === '--reset') {
      flags.set(tok, true);
      continue;
    }
    const eq = tok.indexOf('=');
    if (eq > 0 && valueFlags.has(tok.slice(0, eq))) {
      flags.set(tok.slice(0, eq), tok.slice(eq + 1));
      continue;
    }
    if (valueFlags.has(tok) && i + 1 < argv.length) {
      flags.set(tok, argv[++i]);
      continue;
    }
    if (!tok.startsWith('-')) {
      positional.push(tok);
    }
  }
  return { positional, flags };
}

function parseJsonFlag(raw, fallback = null) {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function parseCsvFlag(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list;
}

function resolveStateDir() {
  return path.resolve(
    process.env.ANTI_CLAUDE_STATE_DIR ||
      path.join(os.homedir(), '.gemini', 'antigravity', 'anti-claude')
  );
}

function readJsonOrFallback(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function buildFencedAgentsSnippet({ projectName, archetype, mode, verifyCommands, traits, team }) {
  const verifyLine = verifyCommands.length > 0 ? verifyCommands.join(' && ') : 'TODO: add verification command';
  const isolationNote =
    mode === 'worktree-only'
      ? 'Keep primary checkout clean on main; route edits into a sibling worktree (`wt.mjs new <type>/<slug>`).'
      : mode === 'protect-main'
        ? 'Avoid direct edits on protected main branches; work in a feature branch or worktree.'
        : 'Observe mode enabled; irreversible T0 actions still require explicit confirmation.';
  const remoteNote = traits?.remoteBlast ? '\n- **Remote / Infra Safety**: Confirm target host/environment before destructive or cluster-wide operations.' : '';
  const hygieneNote = team ? '\n- **Personal Excludes**: Keep personal local notes/scratch rules in `.git/info/exclude` rather than shared commits.' : '';

  return [
    '<!-- BEGIN agy-governance -->',
    `## Project Governance (${projectName} · ${archetype})`,
    `- **Workflow Mode**: \`${mode}\` — ${isolationNote}`,
    `- **Primary Verification**: \`${verifyLine}\`${remoteNote}${hygieneNote}`,
    '<!-- END agy-governance -->',
  ].join('\n');
}

function printOut(obj, asJson, humanLines = []) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
    return;
  }
  for (const line of humanLines) {
    process.stdout.write(`${line}\n`);
  }
}

async function runCli() {
  const [subRaw = 'probe', ...rest] = process.argv.slice(2);
  const sub = String(subRaw || 'probe').toLowerCase();
  const { flags } = parseArgs(rest);
  const asJson = Boolean(flags.get('--json'));
  const stateDir = resolveStateDir();
  const targetDir = path.resolve(flags.get('--dir') || process.cwd());

  if (sub === 'persona') {
    if (flags.get('--reset')) {
      const res = writeUserGovernancePersona({ reset: true }, { stateDir });
      printOut(res, asJson, [res.ok ? `Persona reset: ${res.path}` : `Error: ${res.error}`]);
      if (!res.ok) process.exit(1);
      return;
    }
    if (flags.has('--set')) {
      const parsed = parseJsonFlag(flags.get('--set'), null);
      if (!parsed) {
        const err = { ok: false, error: 'invalid_persona_json' };
        printOut(err, true);
        process.exit(1);
      }
      const res = writeUserGovernancePersona(parsed, { stateDir });
      printOut(res, asJson, [res.ok ? `Persona saved: ${JSON.stringify(res.profile)}` : `Error: ${res.error}`]);
      if (!res.ok) process.exit(1);
      return;
    }
    const cur = readUserGovernancePersona({ stateDir });
    const prior = inferPassiveUserPrior({ stateDir });
    const out = { ok: true, exists: cur.exists, path: cur.path, profile: cur.profile, passivePrior: prior };
    printOut(out, asJson, [
      `Persona exists: ${cur.exists}`,
      `Effective: ${(cur.profile || prior).gitExperience} / ${(cur.profile || prior).autonomyPosture} / review=${(cur.profile || prior).reviewGatePref}`,
    ]);
    return;
  }

  if (sub === 'probe') {
    const persona = readUserGovernancePersona({ stateDir });
    const passivePrior = inferPassiveUserPrior({ stateDir });
    const effectivePersona = persona.profile || passivePrior;
    const probe = probeProjectNeighborhood(targetDir, {
      intent: flags.get('--intent') || '',
      stateDir,
    });
    const recommendation = composeGovernanceRecommendation({
      archetype: probe.archetype,
      traits: probe.traits,
      userPersona: effectivePersona,
      matchedSibling: probe.matchedSibling,
      detectedSignals: probe.signals,
      confidence: probe.confidence,
    });
    const out = { ok: true, personaExists: persona.exists, persona: effectivePersona, passivePrior, probe, recommendation };
    printOut(out, asJson, [
      `Target: ${probe.probeRoot} (archetype=${recommendation.archetype}, confidence=${recommendation.confidence})`,
      `Recommended: mode=${recommendation.mode}, review=${recommendation.gates.review}, shellLocks=${recommendation.gates.shellLocks}`,
      `Evidence: ${recommendation.evidence.join(' | ')}`,
    ]);
    return;
  }

  if (sub === 'replay') {
    const probe = probeProjectNeighborhood(targetDir, { stateDir });
    const persona = readUserGovernancePersona({ stateDir }).profile || inferPassiveUserPrior({ stateDir });
    const defaultRec = composeGovernanceRecommendation({
      archetype: probe.archetype,
      traits: probe.traits,
      userPersona: persona,
      matchedSibling: probe.matchedSibling,
      detectedSignals: probe.signals,
      confidence: probe.confidence,
    });
    const candidateMode = flags.get('--mode') || defaultRec.mode;
    const candidateArchetype = flags.get('--archetype') || defaultRec.archetype;
    const candidateTraits = parseJsonFlag(flags.get('--traits'), defaultRec.traits);
    const candidateGates = parseJsonFlag(flags.get('--gates'), defaultRec.gates);
    const localOnlyRaw = parseCsvFlag(flags.get('--local-only'));
    const maxSessions = Number.parseInt(flags.get('--max-sessions') || '12', 10) || 12;
    const cids = parseCsvFlag(flags.get('--cids')) || [];

    const report = runCounterfactualReplay(targetDir, {
      stateDir,
      candidateMode,
      candidateProfile: flags.get('--profile') || inferRepoProfileFromMode(candidateMode),
      candidateArchetype,
      candidateTraits,
      candidateGates,
      candidateLocalOnlyPaths: localOnlyRaw !== null ? sanitizeLocalOnlyPaths(localOnlyRaw) || [] : defaultRec.suggestedLocalOnlyPaths,
      maxSessions,
      cids,
    });
    printOut(report, asJson, [
      `Replay: ${report.summary.sessionsScanned} session(s), ${report.summary.toolCallsEvaluated} tool call(s)`,
      `Delta: +${report.summary.newlyFlaggedCount} flagged, -${report.summary.newlyAllowedCount} relaxed (confidence=${report.confidenceNote.label})`,
    ]);
    return;
  }

  if (sub === 'plan') {
    const persona = readUserGovernancePersona({ stateDir });
    const effectivePersona = persona.profile || inferPassiveUserPrior({ stateDir });
    const probe = probeProjectNeighborhood(targetDir, {
      intent: flags.get('--intent') || '',
      stateDir,
    });
    const rec = composeGovernanceRecommendation({
      archetype: flags.get('--archetype') || probe.archetype,
      traits: parseJsonFlag(flags.get('--traits'), probe.traits),
      userPersona: effectivePersona,
      matchedSibling: probe.matchedSibling,
      detectedSignals: probe.signals,
      confidence: probe.confidence,
    });
    const mode = flags.get('--mode') || rec.mode;
    if (!VALID_MODES.has(mode)) {
      printOut({ ok: false, error: 'invalid_workflow_mode' }, true);
      process.exit(1);
    }
    const traits = sanitizeProjectTraits(parseJsonFlag(flags.get('--traits'), rec.traits)) || rec.traits;
    const gates = sanitizeProjectGates(parseJsonFlag(flags.get('--gates'), rec.gates)) || rec.gates;
    const localCsv = parseCsvFlag(flags.get('--local-only'));
    const localOnlyPaths = localCsv !== null ? sanitizeLocalOnlyPaths(localCsv) || [] : rec.suggestedLocalOnlyPaths;
    const gitCtx = await resolveCommonGitDirAsync(targetDir).catch(() => null);
    const policyFile = path.join(stateDir, 'git-workflow-policy.json');
    const policy = readJsonOrFallback(policyFile, { schema: 1, defaultMode: 'observe', projects: {} });
    const entryKey = gitCtx?.commonDirKey || normalizePolicyKey(targetDir);
    const beforeEntry = policy.projects?.[entryKey] || null;
    const afterEntry = {
      mode,
      profile: inferRepoProfileFromMode(mode),
      archetype: rec.archetype,
      traits,
      gates,
      displayRoot: gitCtx?.mainRoot || getRealPathPreserveCase(targetDir),
      commonDir: gitCtx?.commonDir || path.join(getRealPathPreserveCase(targetDir), '.git'),
      ...(localOnlyPaths.length > 0 ? { localOnlyPaths } : {}),
    };
    const isTeam = flags.get('--team') === 'true' || traits.shared === true;
    const fencedAgentsMd = buildFencedAgentsSnippet({
      projectName: path.basename(afterEntry.displayRoot) || 'project',
      archetype: rec.archetype,
      mode,
      verifyCommands: probe.verifyCommands,
      traits,
      team: isTeam,
    });
    const out = {
      ok: true,
      isGitRepo: Boolean(gitCtx),
      commonDirKey: entryKey,
      policyDiff: { beforeEntry, afterEntry },
      fencedAgentsMd,
      excludeHint: isTeam && localOnlyPaths.length > 0 ? localOnlyPaths : [],
    };
    printOut(out, asJson, [
      `Plan for ${afterEntry.displayRoot}: ${beforeEntry?.mode || 'unregistered'} -> ${afterEntry.mode} (${afterEntry.archetype})`,
      `Gates: review=${afterEntry.gates.review}, shellLocks=${afterEntry.gates.shellLocks}${afterEntry.gates.remoteKill ? `, remoteKill=${afterEntry.gates.remoteKill}` : ''}`,
    ]);
    return;
  }

  if (sub === 'apply') {
    const mode = String(flags.get('--mode') || '').trim();
    if (!VALID_MODES.has(mode)) {
      printOut({ ok: false, error: 'invalid_or_missing_mode' }, true);
      process.exit(1);
    }
    const rawArch = flags.get('--archetype');
    if (rawArch !== undefined && !isValidProjectArchetype(rawArch)) {
      printOut({ ok: false, error: 'invalid_archetype' }, true);
      process.exit(1);
    }
    const gitCtx = await resolveCommonGitDirAsync(targetDir);
    if (!gitCtx) {
      printOut({ ok: false, error: 'not_git_repo' }, true);
      process.exit(1);
    }
    const policyFile = path.join(stateDir, 'git-workflow-policy.json');
    const snapshotsFile = getSnapshotsFilePath(stateDir);
    fs.mkdirSync(stateDir, { recursive: true });

    const lockRes = withFileLock(
      policyFile,
      () => {
        const rawPolicy = readJsonOrFallback(policyFile, {
          schema: 1,
          defaultMode: 'observe',
          blockForcePushProtected: true,
          blockPushTags: false,
          projects: {},
        });
        const projects = rawPolicy.projects && typeof rawPolicy.projects === 'object' ? { ...rawPolicy.projects } : {};
        const prevEntry = projects[gitCtx.commonDirKey] ? { ...projects[gitCtx.commonDirKey] } : null;
        const reason = String(flags.get('--reason') || 'gov apply').trim().slice(0, 200);

        const parsedTraits = sanitizeProjectTraits(parseJsonFlag(flags.get('--traits'), null)) || prevEntry?.traits || null;
        const incomingGates = sanitizeProjectGates(parseJsonFlag(flags.get('--gates'), null));
        const prevSanitizedGates = sanitizeProjectGates(prevEntry?.gates);
        const parsedGates = incomingGates
          ? sanitizeProjectGates({ ...(prevSanitizedGates || {}), ...incomingGates })
          : prevSanitizedGates || null;
        const localCsv = parseCsvFlag(flags.get('--local-only'));
        const localOnlyPaths =
          localCsv !== null
            ? sanitizeLocalOnlyPaths(localCsv) || []
            : Array.isArray(prevEntry?.localOnlyPaths)
              ? sanitizeLocalOnlyPaths(prevEntry.localOnlyPaths) || []
              : [];
        const exclCsv = parseCsvFlag(flags.get('--sanitize-exclude'));
        const sanitizeExclude =
          exclCsv !== null
            ? sanitizeExcludeList(exclCsv)
            : sanitizeExcludeList(prevEntry?.sanitizeExclude);

        const nextEntry = {
          mode,
          profile: resolveEffectiveProfileForEntry({ mode }, mode),
          ...(rawArch ? { archetype: rawArch } : prevEntry?.archetype ? { archetype: prevEntry.archetype } : {}),
          ...(parsedTraits ? { traits: parsedTraits } : {}),
          ...(parsedGates ? { gates: parsedGates } : {}),
          displayRoot: gitCtx.mainRoot,
          commonDir: gitCtx.commonDir,
          ...(Array.isArray(prevEntry?.protectedBranches) ? { protectedBranches: prevEntry.protectedBranches } : {}),
          ...(typeof prevEntry?.blockPushTags === 'boolean' ? { blockPushTags: prevEntry.blockPushTags } : {}),
          ...(localOnlyPaths.length > 0 ? { localOnlyPaths } : {}),
          ...(sanitizeExclude.length > 0 ? { sanitizeExclude } : {}),
          ...(flags.has('--reason') ? { overrideReason: reason } : prevEntry?.overrideReason ? { overrideReason: prevEntry.overrideReason } : {}),
          updatedAt: Date.now(),
        };

        projects[gitCtx.commonDirKey] = nextEntry;
        const finalDoc = {
          schema: 1,
          defaultMode: VALID_MODES.has(rawPolicy.defaultMode) ? rawPolicy.defaultMode : 'observe',
          blockForcePushProtected: rawPolicy.blockForcePushProtected !== false,
          blockPushTags: rawPolicy.blockPushTags === true,
          projects,
        };
        writeAtomicUtf8(policyFile, `${JSON.stringify(finalDoc, null, 2)}\n`);
        const snapRes = appendRepoGovernanceSnapshotUnlocked(snapshotsFile, gitCtx.commonDirKey, {
          prevEntry,
          reason,
        });
        return { prevEntry, appliedEntry: nextEntry, snapshotCount: snapRes.snapshotCount || 0 };
      },
      { maxWaitMs: 400, staleMs: LOCK_STALE_MS, busyError: 'policy_locked' }
    );

    if (!lockRes?.ok) {
      printOut({ ok: false, error: lockRes?.error || 'policy_locked' }, true);
      process.exit(1);
    }
    const out = { ok: true, commonDirKey: gitCtx.commonDirKey, ...lockRes.value };
    printOut(out, asJson, [`Applied ${mode} to ${gitCtx.mainRoot} (snapshots=${out.snapshotCount})`]);
    return;
  }

  if (sub === 'rollback') {
    const gitCtx = await resolveCommonGitDirAsync(targetDir);
    if (!gitCtx) {
      printOut({ ok: false, error: 'not_git_repo' }, true);
      process.exit(1);
    }
    const policyFile = path.join(stateDir, 'git-workflow-policy.json');
    const snapshotsFile = getSnapshotsFilePath(stateDir);
    const rbRes = rollbackRepoGovernancePolicy(gitCtx, { stateDir, policyFile, snapshotsFile });
    if (!rbRes?.ok) {
      printOut(rbRes, asJson, [`Rollback failed for ${gitCtx.mainRoot}: ${rbRes?.error || 'rollback_failed'}`]);
      process.exit(1);
    }
    printOut(rbRes, asJson, [`Rolled back ${gitCtx.mainRoot} (remaining snapshots=${rbRes.remainingSnapshots})`]);
    return;
  }

  printOut(
    { ok: false, error: 'unknown_subcommand', usage: 'gov.mjs <probe|replay|plan|apply|rollback|persona> [flags]' },
    true
  );
  process.exit(1);
}

runCli().catch((err) => {
  process.stderr.write(`${String(err?.message || err)}\n`);
  process.exit(1);
});
