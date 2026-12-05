/**
 * Daemon-side Git Workflow Service (`maga-git-workflow`):
 * - Atomically manages `~/.gemini/antigravity/anti-claude/git-workflow-policy.json` keyed by normalized `realpath(git-common-dir)`
 * - Surfaces recent deny telemetry from `git-workflow-events.json` & detects stale deleted repo keys
 * - Idempotently syncs/removes the native `maga-git-workflow` plugin with pinned Node executable
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  GIT_WORKFLOW_EVENTS_FILE,
  GIT_WORKFLOW_POLICY_FILE,
  NATIVE_PROJECTS_DIR,
  readJsonOrFallback,
  setBounded,
  writeAtomicUtf8,
} from '../../core/daemon/env.mjs';
import {
  buildPinnedHooksJsonForPlugin,
  extractPluginHookNodeBin,
  isPluginInstalled,
  syncManagedPlugin,
  verifyPluginHookNodeRuntime,
} from './plugin-sync.mjs';
import { resolveLocalProjectDir } from '../../core/daemon/projects.mjs';
import { getAuthorizedProjectDirs, isAuthorizedProjectDir } from '../../core/daemon/worktrees.mjs';
import {
  VALID_REPO_PROFILES,
  VALID_WORKFLOW_MODES,
  hasValidLocalGuardrail,
  readWorkflowPolicy,
  resolveEffectiveProjectPolicy,
} from '../plugin/maga-git-workflow/hooks/git-guard.mjs';
import {
  findGitRootsNoSpawn,
  findMatchingProjectEntry,
  inferRepoProfileFromMode,
  inferWorkflowModeFromProfile,
  inspectGitMarkerNoSpawn,
  isValidProjectArchetype,
  isValidRepoProfile,
  resolveEffectiveProfileForEntry,
  sanitizeExcludeList,
  sanitizeLocalOnlyPaths,
  sanitizeProjectGates,
  sanitizeProjectTraits,
} from '../plugin/maga-git-workflow/lib/repo-profile.mjs';
import {
  composeGovernanceRecommendation,
  inferPassiveUserPrior,
  probeProjectNeighborhood,
  readUserGovernancePersona,
} from '../plugin/maga-git-workflow/lib/governance-probe.mjs';
import { runCounterfactualReplay } from '../plugin/maga-git-workflow/lib/governance-replay.mjs';
import {
  appendRepoGovernanceSnapshotUnlocked,
  getSnapshotsFilePath,
  readRepoSnapshotMeta,
  rollbackRepoGovernancePolicy,
} from '../plugin/maga-git-workflow/lib/governance-snapshots.mjs';
import {
  buildInitialRecommendationFingerprint,
  dismissEvolutionFingerprint,
  evaluateGovernanceEvolution,
  getDismissedFingerprintsForRepo,
  normalizeEvolutionRepoKey,
  readEvolutionState,
} from '../plugin/maga-git-workflow/lib/governance-evolution.mjs';
import {
  invalidateCommonGitDirCache,
  normalizePolicyKey,
  resolveCommonGitDirAsync,
  withFileLock,
} from '../plugin/maga-git-workflow/lib/worktree-core.mjs';

const PLUGIN_NAME = 'maga-git-workflow';
const PLUGIN_FILES = [
  'plugin.json',
  'hooks.json',
  'rules/AGENTS.md',
  'skills/git-workflow/SKILL.md',
  'skills/project-governance/SKILL.md',
  'hooks/git-guard.mjs',
  'lib/shell-parser.mjs',
  'lib/worktree-core.mjs',
  'lib/repo-profile.mjs',
  'lib/secret-scanner.mjs',
  'lib/t0-guards.mjs',
  'lib/governance-probe.mjs',
  'lib/governance-replay.mjs',
  'lib/governance-snapshots.mjs',
  'lib/governance-evolution.mjs',
  'bin/wt.mjs',
  'bin/gov.mjs',
];
const REQUIRED_PLUGIN_FILES = [
  'plugin.json',
  'hooks.json',
  'hooks/git-guard.mjs',
  'lib/shell-parser.mjs',
  'lib/worktree-core.mjs',
  'lib/repo-profile.mjs',
  'lib/secret-scanner.mjs',
  'lib/t0-guards.mjs',
  'lib/governance-probe.mjs',
  'lib/governance-replay.mjs',
  'lib/governance-snapshots.mjs',
  'lib/governance-evolution.mjs',
  'bin/wt.mjs',
  'bin/gov.mjs',
];
const EXECUTABLE_PLUGIN_FILES = new Set(['hooks/git-guard.mjs', 'bin/wt.mjs', 'bin/gov.mjs']);
const LOCK_STALE_MS = 5000;
const EVOLUTION_PROBE_TTL_MS = 10 * 60 * 1000;
const evolutionProbeCache = new Map();

export const GIT_WORKFLOW_ACTIONS = new Set([
  'getGitWorkflowPolicy',
  'setGitWorkflowPolicy',
  'syncGitWorkflowPlugin',
  'probeProjectGovernance',
  'replayProjectGovernance',
  'rollbackProjectGovernance',
  'dismissGovernanceEvolution',
  'initProjectGit',
]);

function withPolicyLock(policyFile, fn, { maxWaitMs = 400 } = {}) {
  return withFileLock(policyFile, fn, {
    maxWaitMs,
    staleMs: LOCK_STALE_MS,
    busyError: 'policy_locked',
  });
}

function getPolicyFilePath(opts = {}) {
  if (opts.policyFile) return opts.policyFile;
  if (opts.stateDir) return path.join(opts.stateDir, 'git-workflow-policy.json');
  return GIT_WORKFLOW_POLICY_FILE;
}

function getEventsFilePath(opts = {}) {
  if (opts.eventsFile) return opts.eventsFile;
  if (opts.stateDir) return path.join(opts.stateDir, 'git-workflow-events.json');
  return GIT_WORKFLOW_EVENTS_FILE;
}

export function isGitWorkflowPluginInstalled(opts = {}) {
  return isPluginInstalled(PLUGIN_NAME, REQUIRED_PLUGIN_FILES, opts);
}

export function buildPinnedGitWorkflowHooksJson(rawText, nodeBin = process.execPath) {
  return buildPinnedHooksJsonForPlugin(PLUGIN_NAME, rawText, nodeBin);
}

export function extractGitWorkflowHookNodeBin(hooksObj) {
  return extractPluginHookNodeBin(PLUGIN_NAME, hooksObj);
}

export function verifyGitWorkflowHookNodeRuntime(opts = {}) {
  return verifyPluginHookNodeRuntime(PLUGIN_NAME, {}, opts);
}

export function syncGitWorkflowPlugin({ remove = false } = {}, opts = {}) {
  return syncManagedPlugin(
    {
      pluginName: PLUGIN_NAME,
      pluginFiles: PLUGIN_FILES,
      requiredFiles: REQUIRED_PLUGIN_FILES,
      executableFiles: EXECUTABLE_PLUGIN_FILES,
      remove,
    },
    opts
  );
}

export function loadGitWorkflowPolicy(opts = {}) {
  const policyFile = getPolicyFilePath(opts);
  const raw = readWorkflowPolicy({ stateDir: path.dirname(policyFile) });
  const normalizedProjects = {};
  for (const [k, v] of Object.entries(raw.projects || {})) {
    const norm = normalizeProjectPolicyEntry(k, v);
    if (norm) normalizedProjects[k] = norm;
  }
  return { ...raw, projects: normalizedProjects };
}

function normalizeProjectPolicyEntry(key, val) {
  if (!val || typeof val !== 'object') return null;
  const derivedMode = VALID_WORKFLOW_MODES.includes(val.mode)
    ? val.mode
    : isValidRepoProfile(val.profile)
      ? inferWorkflowModeFromProfile(val.profile)
      : '';
  if (!derivedMode) return null;
  const cleanLocalOnly = sanitizeLocalOnlyPaths(val.localOnlyPaths);
  const cleanSanitizeExclude = sanitizeExcludeList(val.sanitizeExclude);
  const profile = resolveEffectiveProfileForEntry(val, derivedMode);
  const archetype = isValidProjectArchetype(val.archetype) ? val.archetype.trim() : '';
  const traits = sanitizeProjectTraits(val.traits);
  const gates = sanitizeProjectGates(val.gates);
  const overrideReason = typeof val.overrideReason === 'string' && val.overrideReason.trim() ? val.overrideReason.trim().slice(0, 200) : '';
  return {
    mode: derivedMode,
    profile,
    ...(archetype ? { archetype } : {}),
    ...(traits ? { traits } : {}),
    ...(gates ? { gates } : {}),
    displayRoot: typeof val.displayRoot === 'string' ? val.displayRoot : '',
    commonDir: typeof val.commonDir === 'string' ? val.commonDir : key,
    ...(Array.isArray(val.protectedBranches) ? { protectedBranches: val.protectedBranches.filter(Boolean) } : {}),
    ...(typeof val.blockPushTags === 'boolean' ? { blockPushTags: val.blockPushTags } : {}),
    ...(cleanLocalOnly && cleanLocalOnly.length > 0 ? { localOnlyPaths: cleanLocalOnly } : {}),
    ...(cleanSanitizeExclude.length > 0 ? { sanitizeExclude: cleanSanitizeExclude } : {}),
    ...(overrideReason ? { overrideReason } : {}),
    updatedAt: Number(val.updatedAt) > 0 ? Number(val.updatedAt) : Date.now(),
  };
}

export function saveGitWorkflowPolicyMutation(mutator, opts = {}) {
  const policyFile = getPolicyFilePath(opts);
  const maxWaitMs = opts.lockMaxWaitMs ?? opts.maxWaitMs ?? 400;
  return withPolicyLock(
    policyFile,
    () => {
      const current = loadGitWorkflowPolicy(opts);
      const cloned = {
        schema: 1,
        defaultMode: current.defaultMode,
        blockForcePushProtected: current.blockForcePushProtected,
        blockPushTags: current.blockPushTags,
        projects: { ...(current.projects || {}) },
      };
      const next = mutator(cloned) || cloned;
      const cleanProjects = {};
      for (const [k, v] of Object.entries(next.projects || {})) {
        const normalized = normalizeProjectPolicyEntry(k, v);
        if (normalized) cleanProjects[k] = normalized;
      }
      const finalDoc = {
        schema: 1,
        defaultMode: VALID_WORKFLOW_MODES.includes(next.defaultMode) ? next.defaultMode : 'observe',
        blockForcePushProtected: next.blockForcePushProtected !== false,
        blockPushTags: next.blockPushTags === true,
        projects: cleanProjects,
      };
      writeAtomicUtf8(policyFile, `${JSON.stringify(finalDoc, null, 2)}\n`);
      if (typeof opts.onPolicyWritten === 'function') {
        opts.onPolicyWritten(finalDoc);
      }
      return finalDoc;
    },
    { maxWaitMs }
  );
}

export function findStalePolicyProjects(policy) {
  const stale = [];
  const projects = policy?.projects && typeof policy.projects === 'object' ? policy.projects : {};
  for (const [key, entry] of Object.entries(projects)) {
    const commonExists = Boolean(entry?.commonDir && fs.existsSync(entry.commonDir));
    const keyExists = Boolean(key && fs.existsSync(key));
    const rootExists = Boolean(entry?.displayRoot && fs.existsSync(entry.displayRoot));
    if (!commonExists && !keyExists && !rootExists) {
      stale.push({
        commonDirKey: key,
        displayRoot: entry?.displayRoot || key,
        mode: entry?.mode || 'observe',
      });
    }
  }
  return stale;
}

export function readRecentGuardEvents(opts = {}) {
  const eventsFile = getEventsFilePath(opts);
  const raw = readJsonOrFallback(eventsFile, null);
  const all = Array.isArray(raw?.events) ? raw.events : [];
  const cutoff24h = Date.now() - 24 * 60 * 60 * 1000;
  let denyCount24h = 0;
  for (const ev of all) {
    if (Number(ev?.ts || 0) >= cutoff24h) denyCount24h += 1;
  }
  const recentEvents = all
    .slice(-10)
    .reverse()
    .map((ev) => ({
      ts: Number(ev.ts || 0),
      cid: String(ev.cid || ''),
      repo: String(ev.repo || ''),
      repoName: ev.repo ? path.basename(ev.repo) : '',
      mode: String(ev.mode || 'observe'),
      tool: String(ev.tool || ''),
      reason: String(ev.reason || ''),
    }));
  return { denyCount24h, totalStored: all.length, recentEvents };
}

function resolveEffectiveStateDir(opts = {}) {
  if (opts.stateDir) return opts.stateDir;
  if (opts.policyFile) return path.dirname(opts.policyFile);
  if (opts.eventsFile) return path.dirname(opts.eventsFile);
  return '';
}

function statMtimeMsSafe(p) {
  try {
    return Math.floor(fs.statSync(p).mtimeMs || 0);
  } catch {
    return 0;
  }
}

function buildProbeFsStamp(mainRoot, commonDir = '') {
  return [
    statMtimeMsSafe(mainRoot),
    statMtimeMsSafe(path.join(mainRoot, '.github')),
    statMtimeMsSafe(path.join(mainRoot, '.github', 'workflows')),
    commonDir ? statMtimeMsSafe(path.join(commonDir, 'config')) : 0,
  ].join(':');
}

export function invalidateEvolutionProbeCache(keyOrDir = '') {
  if (!keyOrDir) {
    evolutionProbeCache.clear();
    return;
  }
  const targetNorm = normalizeEvolutionRepoKey(keyOrDir);
  if (!targetNorm) return;
  for (const [k, entry] of Array.from(evolutionProbeCache.entries())) {
    if (
      k.includes(targetNorm) ||
      entry?.commonNorm === targetNorm ||
      entry?.rootNorm === targetNorm
    ) {
      evolutionProbeCache.delete(k);
    }
  }
}

function resolveProbeAndRecForRepo(probeDir, gitCtx, { policy, opts = {}, useCache = false } = {}) {
  const effectiveStateDir = resolveEffectiveStateDir(opts);
  const stateKey = effectiveStateDir || 'default';
  const personaFileMtime = statMtimeMsSafe(path.join(effectiveStateDir || '', 'user-governance-profile.json'));
  const fsStamp = buildProbeFsStamp(probeDir, gitCtx?.commonDir || '');
  const commonNorm = normalizeEvolutionRepoKey(gitCtx?.commonDirKey || '', { platform: opts.platform });
  const rootNorm = normalizeEvolutionRepoKey(probeDir, { platform: opts.platform });
  const cacheKey = [
    commonNorm || rootNorm,
    stateKey,
    opts.homeDir || '',
    opts.launchAgentsDir || '',
    opts.sshConfigPath || '',
    opts.platform || '',
  ].join('|');

  if (useCache && !opts.forceProbe) {
    const cached = evolutionProbeCache.get(cacheKey);
    const age = Date.now() - Number(cached?.ts || 0);
    if (
      cached &&
      age >= 0 &&
      age < EVOLUTION_PROBE_TTL_MS &&
      cached.fsStamp === fsStamp &&
      cached.personaMtime === personaFileMtime
    ) {
      return { probe: cached.probe, rec: cached.rec };
    }
  }

  const probe = probeProjectNeighborhood(probeDir, {
    policy,
    stateDir: effectiveStateDir,
    homeDir: opts.homeDir,
    launchAgentsDir: opts.launchAgentsDir,
    sshConfigPath: opts.sshConfigPath,
    platform: opts.platform,
  });
  const personaState = readUserGovernancePersona({ stateDir: effectiveStateDir });
  const effectivePersona = personaState.profile || null;
  const rec = composeGovernanceRecommendation({
    archetype: probe.archetype,
    traits: probe.traits,
    userPersona: effectivePersona,
    matchedSibling: probe.matchedSibling,
    detectedSignals: probe.signals,
    confidence: probe.confidence,
  });

  if (useCache) {
    setBounded(
      evolutionProbeCache,
      cacheKey,
      {
        ts: Date.now(),
        fsStamp,
        personaMtime: personaFileMtime,
        commonNorm,
        rootNorm,
        probe,
        rec,
      },
      48
    );
  }
  return { probe, rec };
}

function buildRecommendationSummary(rec, probe, initFp) {
  return {
    mode: rec.mode,
    profile: rec.profile,
    archetype: rec.archetype,
    traits: rec.traits,
    gates: rec.gates,
    confidence: rec.confidence,
    reasons: rec.evidence.slice(0, 2),
    matchedSibling: rec.matchedSibling || '',
    suggestedLocalOnlyPaths: rec.suggestedLocalOnlyPaths,
    plainLanguageMode: rec.plainLanguageMode,
    fingerprint: initFp,
  };
}

export async function getProjectWorkflowPolicyBadgeAsync(dirPath, opts = {}) {
  const absDir = resolveLocalProjectDir(dirPath);
  if (!absDir) return null;
  const effectiveStateDir = resolveEffectiveStateDir(opts);
  const evolutionState = readEvolutionState({
    stateDir: effectiveStateDir,
    stateFile: opts.evolutionStateFile,
  });
  const policy = loadGitWorkflowPolicy(opts);
  const fsInspect = inspectGitMarkerNoSpawn(absDir, { stopAtHome: true, homeDir: opts.homeDir });
  let gitCtx = fsInspect.state === 'ready' ? fsInspect.roots : null;
  if (!gitCtx && fsInspect.state === 'corrupt') {
    gitCtx = await resolveCommonGitDirAsync(absDir);
  }

  if (!gitCtx) {
    const repoKey = normalizeEvolutionRepoKey(absDir, { platform: opts.platform });
    const hasLocalGuard = hasValidLocalGuardrail(absDir);
    const regMatch = findMatchingProjectEntry(policy.projects, { mainRoot: absDir });
    if (fsInspect.state === 'corrupt' || hasLocalGuard || regMatch.source !== 'default') {
      if (hasLocalGuard) {
        return {
          gitState: 'ready',
          mode: 'worktree-only',
          source: 'local-guardrail',
          localGuardrailActive: true,
          commonDirKey: regMatch.entry?.commonDir ? normalizePolicyKey(regMatch.entry.commonDir) : repoKey,
          mainRoot: absDir,
          archetype: regMatch.entry?.archetype || 'app',
          traits: regMatch.entry?.traits || { liveCheckout: true, shared: false, remoteBlast: false },
          gates: regMatch.entry?.gates || null,
          snapshotMeta: { count: 0, latestTs: 0, latestReason: '' },
        };
      }
      return {
        gitState: 'unknown',
        mode: regMatch.entry?.mode || 'observe',
        source: regMatch.source === 'default' ? 'unknown' : regMatch.source,
        localGuardrailActive: false,
        dirKey: repoKey,
        mainRoot: absDir,
        archetype: regMatch.entry?.archetype || 'unclassified',
        traits: regMatch.entry?.traits || null,
        gates: regMatch.entry?.gates || null,
        snapshotMeta: { count: 0, latestTs: 0, latestReason: '' },
      };
    }

    const { probe, rec } = resolveProbeAndRecForRepo(absDir, null, { policy, opts, useCache: false });
    const initFp = buildInitialRecommendationFingerprint(rec, { ...probe, hasGit: false });
    const dismissedSet = getDismissedFingerprintsForRepo(repoKey, evolutionState, { platform: opts.platform });
    return {
      gitState: 'none',
      mode: 'observe',
      source: 'default',
      localGuardrailActive: false,
      dirKey: repoKey,
      mainRoot: absDir,
      archetype: 'unclassified',
      traits: null,
      gates: null,
      recommendation: buildRecommendationSummary(rec, probe, initFp),
      dismissed: dismissedSet.has(initFp),
      snapshotMeta: { count: 0, latestTs: 0, latestReason: '' },
    };
  }

  const eff = resolveEffectiveProjectPolicy(gitCtx, policy);
  const snapshotMeta = readRepoSnapshotMeta(gitCtx.commonDirKey, {
    stateDir: effectiveStateDir || path.dirname(getPolicyFilePath(opts)),
    snapshotsFile: opts.snapshotsFile,
  });
  const localGuardrailActive = hasValidLocalGuardrail(gitCtx.mainRoot);
  if (localGuardrailActive) {
    return {
      gitState: 'ready',
      mode: 'worktree-only',
      source: 'local-guardrail',
      localGuardrailActive: true,
      commonDirKey: gitCtx.commonDirKey,
      mainRoot: gitCtx.mainRoot,
      archetype: eff.entry?.archetype || 'app',
      traits: eff.entry?.traits || { liveCheckout: true, shared: false, remoteBlast: false },
      gates: eff.entry?.gates || null,
      snapshotMeta,
    };
  }

  const dismissedSet = getDismissedFingerprintsForRepo(gitCtx.commonDirKey, evolutionState, {
    platform: opts.platform,
  });

  const badge = {
    gitState: 'ready',
    mode: eff.mode,
    source: eff.source,
    localGuardrailActive: false,
    commonDirKey: gitCtx.commonDirKey,
    mainRoot: gitCtx.mainRoot,
    archetype: eff.entry?.archetype || 'unclassified',
    traits: eff.entry?.traits || null,
    gates: eff.entry?.gates || null,
    snapshotMeta,
  };

  if (eff.source === 'default') {
    const { probe, rec } = resolveProbeAndRecForRepo(gitCtx.mainRoot, gitCtx, { policy, opts, useCache: false });
    const initFp = buildInitialRecommendationFingerprint(rec, { ...probe, hasGit: true });
    badge.recommendation = buildRecommendationSummary(rec, probe, initFp);
    badge.dismissed = dismissedSet.has(initFp);
  } else if (eff.source === 'project' && eff.entry) {
    const { probe, rec } = resolveProbeAndRecForRepo(gitCtx.mainRoot, gitCtx, { policy, opts, useCache: true });
    const eventsDoc = readJsonOrFallback(getEventsFilePath(opts), null);
    const guardEvents = Array.isArray(eventsDoc?.events) ? eventsDoc.events : [];
    badge.evolution = evaluateGovernanceEvolution({
      currentEntry: eff.entry,
      probe,
      recommendation: rec,
      guardEvents,
      now: opts.now || Date.now(),
      dismissedFingerprints: dismissedSet,
      platform: opts.platform,
      enableUpwardEvolution: opts.enableUpwardEvolution === true,
    });
  }
  return badge;
}

export async function getGitWorkflowStatus(payload = {}, opts = {}) {
  const policy = loadGitWorkflowPolicy(opts);
  const pluginInstalled = isGitWorkflowPluginInstalled(opts);
  const hookNode = verifyGitWorkflowHookNodeRuntime(opts);
  const eventsMeta = readRecentGuardEvents(opts);
  const staleProjects = findStalePolicyProjects(policy);

  const authorizedDirs = Array.isArray(opts.authorizedDirs)
    ? opts.authorizedDirs
    : getAuthorizedProjectDirs({ nativeProjectsDir: opts.nativeProjectsDir || NATIVE_PROJECTS_DIR });

  const seenKeys = new Set();
  const projectsSummary = [];
  for (const dir of authorizedDirs) {
    const gitCtx = await resolveCommonGitDirAsync(dir);
    if (!gitCtx || seenKeys.has(gitCtx.commonDirKey)) continue;
    seenKeys.add(gitCtx.commonDirKey);
    const localGuardrailActive = hasValidLocalGuardrail(gitCtx.mainRoot);
    const eff = resolveEffectiveProjectPolicy(gitCtx, policy);
    const overrideEntry = policy.projects?.[gitCtx.commonDirKey] || null;
    projectsSummary.push({
      id: gitCtx.commonDirKey,
      name: path.basename(gitCtx.mainRoot) || gitCtx.mainRoot,
      dirPath: gitCtx.mainRoot,
      commonDir: gitCtx.commonDir,
      mode: localGuardrailActive ? 'worktree-only' : eff.mode,
      profile: localGuardrailActive ? 'live-daemon' : eff.profile,
      source: localGuardrailActive ? 'local-guardrail' : eff.source,
      overrideMode: overrideEntry?.mode || '',
      overrideProfile: overrideEntry?.profile || '',
      remoteKill: eff.entry?.gates?.remoteKill || 'guarded',
      localGuardrailActive,
      protectedBranches: Array.from(eff.protectedBranches),
    });
  }

  for (const [key, entry] of Object.entries(policy.projects || {})) {
    if (seenKeys.has(key)) continue;
    if (!entry?.commonDir && !entry?.displayRoot) continue;
    const isStale = staleProjects.some((s) => s.commonDirKey === key);
    if (isStale) continue;
    projectsSummary.push({
      id: key,
      name: path.basename(entry.displayRoot || key) || key,
      dirPath: entry.displayRoot || key,
      commonDir: entry.commonDir || key,
      mode: entry.mode,
      profile: resolveEffectiveProfileForEntry(entry, entry.mode),
      source: 'project',
      overrideMode: entry.mode,
      overrideProfile: entry.profile || '',
      remoteKill: entry.gates?.remoteKill || 'guarded',
      localGuardrailActive: false,
      protectedBranches: Array.isArray(entry.protectedBranches) ? entry.protectedBranches : ['main', 'master'],
    });
  }

  return {
    ok: true,
    pluginInstalled,
    hookNode,
    guardActive: Boolean(pluginInstalled && hookNode?.ok && hookNode?.pinned !== false),
    policy,
    projectsSummary,
    staleProjects,
    recentEvents: eventsMeta.recentEvents,
    denyCount24h: eventsMeta.denyCount24h,
  };
}

export async function setGitWorkflowPolicy(payload = {}, opts = {}) {
  const updatesGlobal =
    typeof payload.defaultMode === 'string' ||
    typeof payload.blockForcePushProtected === 'boolean' ||
    typeof payload.blockPushTags === 'boolean' ||
    payload.pruneStale === true;

  let projectChange = null;
  if (typeof payload.dirPath === 'string' && payload.dirPath.trim()) {
    const absProj = resolveLocalProjectDir(payload.dirPath);
    if (!absProj) return { ok: false, error: 'invalid_project_dir' };
    if (
      !opts.allowUnregistered &&
      !isAuthorizedProjectDir(absProj, {
        authorizedDirs: opts.authorizedDirs || null,
        nativeProjectsDir: opts.nativeProjectsDir || NATIVE_PROJECTS_DIR,
      })
    ) {
      return { ok: false, error: 'unregistered_project_dir' };
    }
    const gitCtx = await resolveCommonGitDirAsync(absProj);
    if (!gitCtx) return { ok: false, error: 'not_git_repo' };
    const rawProfile = typeof payload.profile === 'string' ? payload.profile.trim() : '';
    if (rawProfile && rawProfile !== 'default' && !isValidRepoProfile(rawProfile)) {
      return { ok: false, error: 'invalid_repo_profile' };
    }
    const rawMode = String(payload.mode || '').trim();
    const nextMode = rawMode || (rawProfile && rawProfile !== 'default' ? inferWorkflowModeFromProfile(rawProfile) : rawProfile);
    if (nextMode && nextMode !== 'default' && !VALID_WORKFLOW_MODES.includes(nextMode)) {
      return { ok: false, error: 'invalid_workflow_mode' };
    }
    const rawArch = typeof payload.archetype === 'string' ? payload.archetype.trim() : '';
    if (rawArch && !isValidProjectArchetype(rawArch)) {
      return { ok: false, error: 'invalid_project_archetype' };
    }
    const rawOverrideReason =
      typeof payload.overrideReason === 'string' ? payload.overrideReason.trim().slice(0, 200) : undefined;
    const attachReviewSource = (gatesObj) => {
      if (!gatesObj) return gatesObj;
      const isEvo = /^evolution:/i.test(rawOverrideReason || '');
      if ((['off', 'semi', 'auto'].includes(gatesObj.review) || gatesObj.review === 'inherit') && !gatesObj.reviewSource) {
        return { ...gatesObj, reviewSource: isEvo ? 'auto' : 'user' };
      }
      return gatesObj;
    };
    const nextGates = payload.gates !== undefined ? attachReviewSource(sanitizeProjectGates(payload.gates)) : undefined;
    const gatesPatch = payload.gatesPatch !== undefined ? attachReviewSource(sanitizeProjectGates(payload.gatesPatch)) : null;
    if (payload.gatesPatch !== undefined && !gatesPatch) {
      return { ok: false, error: 'invalid_project_gates' };
    }
    projectChange = {
      absProj,
      gitCtx,
      nextMode,
      nextProfile: rawProfile && rawProfile !== 'default' ? rawProfile : '',
      nextArchetype: rawArch,
      nextTraits: payload.traits !== undefined ? sanitizeProjectTraits(payload.traits) : undefined,
      nextGates,
      gatesPatch,
      nextOverrideReason: rawOverrideReason,
    };
  } else if (typeof payload.commonDirKey === 'string' && payload.commonDirKey.trim() && (payload.mode === 'default' || !payload.mode)) {
    projectChange = { deleteKey: payload.commonDirKey.trim() };
  } else if (!updatesGlobal) {
    return { ok: false, error: 'missing_policy_update' };
  }

  let snapshotPending = null;
  const effectiveStateDir = resolveEffectiveStateDir(opts) || path.dirname(getPolicyFilePath(opts));
  const targetSnapshotsFile = opts.snapshotsFile || getSnapshotsFilePath(effectiveStateDir);

  const lockRes = saveGitWorkflowPolicyMutation(
    (draft) => {
      snapshotPending = null;
      if (typeof payload.defaultMode === 'string' && VALID_WORKFLOW_MODES.includes(payload.defaultMode)) {
        draft.defaultMode = payload.defaultMode;
      }
      if (typeof payload.blockForcePushProtected === 'boolean') {
        draft.blockForcePushProtected = payload.blockForcePushProtected;
      }
      if (typeof payload.blockPushTags === 'boolean') {
        draft.blockPushTags = payload.blockPushTags;
      }
      if (payload.pruneStale === true) {
        for (const stale of findStalePolicyProjects(draft)) {
          delete draft.projects[stale.commonDirKey];
        }
      }
      if (projectChange?.deleteKey) {
        const hadEntry = draft.projects[projectChange.deleteKey] ? { ...draft.projects[projectChange.deleteKey] } : null;
        if (hadEntry) {
          snapshotPending = {
            commonDirKey: projectChange.deleteKey,
            prevEntry: hadEntry,
            reason: typeof payload.snapshotReason === 'string' ? payload.snapshotReason : 'reset to default',
          };
        }
        delete draft.projects[projectChange.deleteKey];
      } else if (projectChange?.gitCtx) {
        const { gitCtx, nextMode } = projectChange;
        const rawPrev = draft.projects[gitCtx.commonDirKey] ? { ...draft.projects[gitCtx.commonDirKey] } : null;
        const hasProjectFieldUpdates = Boolean(
          projectChange.gatesPatch ||
            projectChange.nextGates !== undefined ||
            projectChange.nextTraits !== undefined ||
            projectChange.nextArchetype
        );
        if (nextMode === 'default' || (!nextMode && !hasProjectFieldUpdates)) {
          if (rawPrev) {
            snapshotPending = {
              commonDirKey: gitCtx.commonDirKey,
              prevEntry: rawPrev,
              reason: typeof payload.snapshotReason === 'string' ? payload.snapshotReason : 'reset to default',
            };
          }
          delete draft.projects[gitCtx.commonDirKey];
          const normRoot = normalizePolicyKey(gitCtx.mainRoot);
          if (normRoot && normRoot !== gitCtx.commonDirKey) {
            delete draft.projects[normRoot];
          }
        } else {
          const effectiveMode =
            nextMode ||
            (rawPrev && VALID_WORKFLOW_MODES.includes(rawPrev.mode) ? rawPrev.mode : null) ||
            (VALID_WORKFLOW_MODES.includes(draft.defaultMode) ? draft.defaultMode : 'observe');
          snapshotPending = {
            commonDirKey: gitCtx.commonDirKey,
            prevEntry: rawPrev,
            reason:
              (typeof payload.snapshotReason === 'string' && payload.snapshotReason.trim()) ||
              projectChange.nextOverrideReason ||
              'ui policy update',
          };
          const prevEntry = rawPrev || {};
          const nextLocalOnly = Array.isArray(payload.localOnlyPaths)
            ? sanitizeLocalOnlyPaths(payload.localOnlyPaths)
            : sanitizeLocalOnlyPaths(prevEntry.localOnlyPaths);
          const nextSanitizeExclude = Array.isArray(payload.sanitizeExclude)
            ? sanitizeExcludeList(payload.sanitizeExclude)
            : sanitizeExcludeList(prevEntry.sanitizeExclude);
          const resolvedProfile =
            projectChange.nextProfile ||
            (rawPrev?.profile && inferWorkflowModeFromProfile(rawPrev.profile) === effectiveMode
              ? rawPrev.profile
              : inferRepoProfileFromMode(effectiveMode));
          const resolvedArch = projectChange.nextArchetype || (isValidProjectArchetype(prevEntry.archetype) ? prevEntry.archetype : '');
          const resolvedTraits =
            projectChange.nextTraits !== undefined ? projectChange.nextTraits : sanitizeProjectTraits(prevEntry.traits);
          const prevGates = sanitizeProjectGates(prevEntry.gates);
          let resolvedGates = projectChange.nextGates !== undefined ? projectChange.nextGates : prevGates;
          if (projectChange.gatesPatch) {
            resolvedGates = sanitizeProjectGates({ ...(resolvedGates || {}), ...projectChange.gatesPatch });
          }
          const resolvedReason =
            projectChange.nextOverrideReason !== undefined
              ? projectChange.nextOverrideReason
              : typeof prevEntry.overrideReason === 'string'
                ? prevEntry.overrideReason.trim().slice(0, 200)
                : '';
          draft.projects[gitCtx.commonDirKey] = {
            mode: effectiveMode,
            profile: resolvedProfile,
            ...(resolvedArch ? { archetype: resolvedArch } : {}),
            ...(resolvedTraits ? { traits: resolvedTraits } : {}),
            ...(resolvedGates ? { gates: resolvedGates } : {}),
            displayRoot: gitCtx.mainRoot,
            commonDir: gitCtx.commonDir,
            ...(Array.isArray(prevEntry.protectedBranches) ? { protectedBranches: prevEntry.protectedBranches } : {}),
            ...(typeof prevEntry.blockPushTags === 'boolean' ? { blockPushTags: prevEntry.blockPushTags } : {}),
            ...(nextLocalOnly && nextLocalOnly.length > 0 ? { localOnlyPaths: nextLocalOnly } : {}),
            ...(nextSanitizeExclude.length > 0 ? { sanitizeExclude: nextSanitizeExclude } : {}),
            ...(resolvedReason ? { overrideReason: resolvedReason } : {}),
            updatedAt: Date.now(),
          };
        }
      }
      return draft;
    },
    {
      ...opts,
      onPolicyWritten: () => {
        if (snapshotPending && payload.skipSnapshot !== true) {
          appendRepoGovernanceSnapshotUnlocked(targetSnapshotsFile, snapshotPending.commonDirKey, {
            prevEntry: snapshotPending.prevEntry,
            reason: snapshotPending.reason,
          });
        }
      },
    }
  );

  if (!lockRes?.ok) {
    return {
      ok: false,
      error: lockRes?.error || 'policy_locked',
      retryable: lockRes?.retryable !== false,
    };
  }

  if (projectChange?.gitCtx) {
    invalidateEvolutionProbeCache(projectChange.gitCtx.commonDirKey);
  }
  if (projectChange?.absProj) {
    invalidateEvolutionProbeCache(projectChange.absProj);
  }
  if (projectChange?.deleteKey) {
    invalidateEvolutionProbeCache(projectChange.deleteKey);
  }

  const statusRes = await getGitWorkflowStatus(payload, opts);
  if (projectChange?.gitCtx) {
    statusRes.snapshotMeta = readRepoSnapshotMeta(projectChange.gitCtx.commonDirKey, {
      stateDir: effectiveStateDir,
      snapshotsFile: targetSnapshotsFile,
    });
  }
  return statusRes;
}

function authorizeProjectGovernanceDir(dirPath, opts = {}) {
  const absProj = resolveLocalProjectDir(dirPath);
  if (!absProj) return { ok: false, error: 'invalid_project_dir', absProj: '' };
  if (
    !opts.allowUnregistered &&
    !isAuthorizedProjectDir(absProj, {
      authorizedDirs: opts.authorizedDirs || null,
      nativeProjectsDir: opts.nativeProjectsDir || NATIVE_PROJECTS_DIR,
    })
  ) {
    return { ok: false, error: 'unregistered_project_dir', absProj: '' };
  }
  return { ok: true, absProj };
}

export async function probeProjectGovernance(payload = {}, opts = {}) {
  const auth = authorizeProjectGovernanceDir(payload.dirPath, opts);
  if (!auth.ok) return { ok: false, error: auth.error };

  const effectiveStateDir = resolveEffectiveStateDir(opts);
  const policy = loadGitWorkflowPolicy(opts);
  const personaState = readUserGovernancePersona({ stateDir: effectiveStateDir });
  const passivePrior = inferPassiveUserPrior({ policy, stateDir: effectiveStateDir });
  const effectivePersona = personaState.profile || passivePrior;
  const probe = probeProjectNeighborhood(auth.absProj, {
    policy,
    intent: typeof payload.intent === 'string' ? payload.intent : '',
    stateDir: effectiveStateDir,
    homeDir: opts.homeDir,
    launchAgentsDir: opts.launchAgentsDir,
    sshConfigPath: opts.sshConfigPath,
    platform: opts.platform,
  });
  const recommendation = composeGovernanceRecommendation({
    archetype: probe.archetype,
    traits: probe.traits,
    userPersona: effectivePersona,
    matchedSibling: probe.matchedSibling,
    detectedSignals: probe.signals,
    confidence: probe.confidence,
  });
  return {
    ok: true,
    personaExists: personaState.exists,
    probe,
    recommendation,
  };
}

export async function replayProjectGovernance(payload = {}, opts = {}) {
  const auth = authorizeProjectGovernanceDir(payload.dirPath, opts);
  if (!auth.ok) return { ok: false, error: auth.error };

  const effectiveStateDir = resolveEffectiveStateDir(opts);
  const replay = runCounterfactualReplay(auth.absProj, {
    candidateMode: typeof payload.candidateMode === 'string' ? payload.candidateMode : 'observe',
    candidateProfile: typeof payload.candidateProfile === 'string' ? payload.candidateProfile : '',
    candidateArchetype: typeof payload.candidateArchetype === 'string' ? payload.candidateArchetype : '',
    candidateTraits: payload.candidateTraits && typeof payload.candidateTraits === 'object' ? payload.candidateTraits : null,
    candidateGates: payload.candidateGates && typeof payload.candidateGates === 'object' ? payload.candidateGates : null,
    candidateLocalOnlyPaths: Array.isArray(payload.candidateLocalOnlyPaths) ? payload.candidateLocalOnlyPaths : [],
    stateDir: effectiveStateDir,
    brainDir: opts.brainDir,
    convWtDir: opts.convWtDir,
    pluginsDir: opts.pluginsDir,
    homeDir: opts.homeDir,
    maxSessions: Number(payload.maxSessions) > 0 ? Math.min(24, Number(payload.maxSessions)) : 12,
    cids: Array.isArray(payload.cids) ? payload.cids : [],
    transcriptPaths: opts.transcriptPaths,
  });
  return { ok: true, replay };
}

export async function rollbackProjectGovernance(payload = {}, opts = {}) {
  const auth = authorizeProjectGovernanceDir(payload.dirPath, opts);
  if (!auth.ok) return { ok: false, error: auth.error };

  const gitCtx = await resolveCommonGitDirAsync(auth.absProj);
  if (!gitCtx) return { ok: false, error: 'not_git_repo' };

  const policyFile = getPolicyFilePath(opts);
  const effectiveStateDir = resolveEffectiveStateDir(opts) || path.dirname(policyFile);
  const rb = rollbackRepoGovernancePolicy(gitCtx, {
    stateDir: effectiveStateDir,
    policyFile,
    snapshotsFile: opts.snapshotsFile || getSnapshotsFilePath(effectiveStateDir),
  });
  if (!rb?.ok) return rb;

  invalidateEvolutionProbeCache(gitCtx.commonDirKey);
  invalidateEvolutionProbeCache(auth.absProj);
  const workflowPolicy = await getProjectWorkflowPolicyBadgeAsync(auth.absProj, { ...opts, forceProbe: true });
  return { ...rb, workflowPolicy };
}

export async function dismissGovernanceEvolution(payload = {}, opts = {}) {
  const auth = authorizeProjectGovernanceDir(payload.dirPath, opts);
  if (!auth.ok) return { ok: false, error: auth.error };

  const fingerprint = typeof payload.fingerprint === 'string' ? payload.fingerprint.trim() : '';
  if (!fingerprint || fingerprint.length > 180) {
    return { ok: false, error: 'invalid_fingerprint' };
  }

  const gitCtx = await resolveCommonGitDirAsync(auth.absProj);
  const repoKey = gitCtx?.commonDirKey || normalizeEvolutionRepoKey(auth.absProj, { platform: opts.platform });
  const effectiveStateDir = resolveEffectiveStateDir(opts) || path.dirname(getPolicyFilePath(opts));
  const res = dismissEvolutionFingerprint(
    repoKey,
    {
      fingerprint,
      direction: typeof payload.direction === 'string' ? payload.direction : '',
      reason: typeof payload.reason === 'string' ? payload.reason : '',
    },
    {
      stateDir: effectiveStateDir,
      stateFile: opts.evolutionStateFile,
      platform: opts.platform,
    }
  );
  if (res.ok) invalidateEvolutionProbeCache(repoKey);
  return res;
}

export async function initProjectGit(payload = {}, opts = {}) {
  const auth = authorizeProjectGovernanceDir(payload.dirPath, opts);
  if (!auth.ok) return { ok: false, error: auth.error };

  const rawMode = typeof payload.mode === 'string' ? payload.mode.trim() : '';
  const requestedMode = rawMode || 'observe';
  if (!VALID_WORKFLOW_MODES.includes(requestedMode)) {
    return { ok: false, error: 'invalid_workflow_mode' };
  }

  const execGit =
    typeof opts.execGitSync === 'function'
      ? (args) => opts.execGitSync(auth.absProj, args)
      : (args) =>
          execFileSync('git', args, {
            cwd: auth.absProj,
            encoding: 'utf8',
            windowsHide: true,
            timeout: 5000,
            stdio: ['ignore', 'pipe', 'pipe'],
          });

  const fsInspect = inspectGitMarkerNoSpawn(auth.absProj, { stopAtHome: true, homeDir: opts.homeDir });
  if (fsInspect.state !== 'none') {
    return { ok: false, error: 'already_git' };
  }

  try {
    execGit(['init', '-b', 'main']);
  } catch {
    try {
      execGit(['init']);
      execGit(['symbolic-ref', 'HEAD', 'refs/heads/main']);
    } catch (err) {
      return { ok: false, error: String(err?.message || 'git_init_failed') };
    }
  }
  invalidateCommonGitDirCache(auth.absProj);

  const gitCtx = findGitRootsNoSpawn(auth.absProj, { stopAtHome: true, homeDir: opts.homeDir }) || (await resolveCommonGitDirAsync(auth.absProj));
  if (!gitCtx) {
    return { ok: false, error: 'git_init_failed' };
  }

  let hasCommit = false;
  try {
    execGit(['rev-parse', '--verify', 'HEAD']);
    hasCommit = true;
  } catch {
    hasCommit = false;
  }

  let appliedMode = requestedMode;
  let downgradedFromWorktree = false;
  let downgradeReason = '';

  if (!hasCommit && requestedMode === 'worktree-only') {
    // Only create an empty root commit — NEVER stage untracked files or secrets
    try {
      execGit(['commit', '--allow-empty', '-m', 'chore: initialize repository']);
      hasCommit = true;
    } catch {
      appliedMode = 'protect-main';
      downgradedFromWorktree = true;
      downgradeReason = 'missing_git_identity_for_initial_commit';
    }
  }

  const setRes = await setGitWorkflowPolicy(
    {
      dirPath: auth.absProj,
      mode: appliedMode,
      archetype: payload.archetype,
      traits: payload.traits,
      gates: payload.gates,
      localOnlyPaths: payload.localOnlyPaths,
      overrideReason: typeof payload.overrideReason === 'string' && payload.overrideReason.trim()
        ? payload.overrideReason.trim()
        : 'initProjectGit',
    },
    { ...opts, allowUnregistered: true }
  );
  if (!setRes?.ok) {
    return setRes || { ok: false, error: 'policy_apply_failed' };
  }

  invalidateEvolutionProbeCache(auth.absProj);
  invalidateEvolutionProbeCache(gitCtx.commonDirKey);
  const workflowPolicy = await getProjectWorkflowPolicyBadgeAsync(auth.absProj, { ...opts, forceProbe: true });
  return {
    ok: true,
    initialized: true,
    appliedMode,
    downgradedFromWorktree,
    downgradeReason,
    workflowPolicy,
  };
}

export async function handleGitWorkflowRpc(action, payload = {}, opts = {}) {
  switch (action) {
    case 'getGitWorkflowPolicy':
      return getGitWorkflowStatus(payload, opts);
    case 'setGitWorkflowPolicy':
      return setGitWorkflowPolicy(payload, opts);
    case 'syncGitWorkflowPlugin':
      return syncGitWorkflowPlugin(payload, opts);
    case 'probeProjectGovernance':
      return probeProjectGovernance(payload, opts);
    case 'replayProjectGovernance':
      return replayProjectGovernance(payload, opts);
    case 'rollbackProjectGovernance':
      return rollbackProjectGovernance(payload, opts);
    case 'dismissGovernanceEvolution':
      return dismissGovernanceEvolution(payload, opts);
    case 'initProjectGit':
      return initProjectGit(payload, opts);
    default:
      return { ok: false, error: 'unknown_git_workflow_action' };
  }
}
