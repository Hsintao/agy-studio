/**
 * Daemon-side Git Workflow Service (`maga-git-workflow`):
 * - Atomically manages `~/.gemini/antigravity/anti-claude/git-workflow-policy.json` keyed by normalized `realpath(git-common-dir)`
 * - Surfaces recent deny telemetry from `git-workflow-events.json` & detects stale deleted repo keys
 * - Idempotently syncs/removes the native `maga-git-workflow` plugin with pinned Node executable
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  GIT_WORKFLOW_EVENTS_FILE,
  GIT_WORKFLOW_POLICY_FILE,
  NATIVE_PROJECTS_DIR,
  readJsonOrFallback,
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
  inferRepoProfileFromMode,
  inferWorkflowModeFromProfile,
  isValidProjectArchetype,
  isValidRepoProfile,
  resolveEffectiveProfileForEntry,
  sanitizeExcludeList,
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
  'bin/wt.mjs',
  'bin/gov.mjs',
];
const EXECUTABLE_PLUGIN_FILES = new Set(['hooks/git-guard.mjs', 'bin/wt.mjs', 'bin/gov.mjs']);
const LOCK_STALE_MS = 5000;

export const GIT_WORKFLOW_ACTIONS = new Set([
  'getGitWorkflowPolicy',
  'setGitWorkflowPolicy',
  'syncGitWorkflowPlugin',
  'probeProjectGovernance',
  'replayProjectGovernance',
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

function sanitizeLocalOnlyPaths(rawList) {
  if (!Array.isArray(rawList)) return null;
  const cleaned = [];
  const seen = new Set();
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const rawTrimmed = item.trim();
    if (!rawTrimmed) continue;
    if (path.posix.isAbsolute(rawTrimmed) || path.win32.isAbsolute(rawTrimmed) || rawTrimmed.startsWith('\\')) {
      continue;
    }
    const trimmed = rawTrimmed
      .replace(/\\/g, '/')
      .replace(/^\.\/+/, '')
      .replace(/\/+$/g, '')
      .replace(/\/\*\*$/, '');
    if (!trimmed || trimmed === '.' || trimmed === '*' || trimmed === '**') continue;
    const segs = trimmed.split('/');
    if (segs.some((s) => !s || s === '.' || s === '..' || s === '*' || s === '**')) continue;
    if (trimmed === '.agents/hooks' || trimmed === '.agents/hooks.json' || trimmed.startsWith('.agents/hooks/')) continue;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      cleaned.push(trimmed);
    }
  }
  return cleaned;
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
  return '';
}

export async function getProjectWorkflowPolicyBadgeAsync(dirPath, opts = {}) {
  const absDir = resolveLocalProjectDir(dirPath);
  if (!absDir) return null;
  const gitCtx = await resolveCommonGitDirAsync(absDir);
  if (!gitCtx) return null;
  const policy = loadGitWorkflowPolicy(opts);
  const localGuardrailActive = hasValidLocalGuardrail(gitCtx.mainRoot);
  if (localGuardrailActive) {
    return {
      mode: 'worktree-only',
      source: 'local-guardrail',
      localGuardrailActive: true,
      commonDirKey: gitCtx.commonDirKey,
      mainRoot: gitCtx.mainRoot,
      archetype: 'app',
      traits: { liveCheckout: true, shared: false, remoteBlast: false },
      gates: null,
    };
  }
  const eff = resolveEffectiveProjectPolicy(gitCtx, policy);
  const badge = {
    mode: eff.mode,
    source: eff.source,
    localGuardrailActive: false,
    commonDirKey: gitCtx.commonDirKey,
    mainRoot: gitCtx.mainRoot,
    archetype: eff.entry?.archetype || 'unclassified',
    traits: eff.entry?.traits || null,
    gates: eff.entry?.gates || null,
  };
  if (eff.source === 'default') {
    const effectiveStateDir = resolveEffectiveStateDir(opts);
    const probe = probeProjectNeighborhood(gitCtx.mainRoot, { policy, stateDir: effectiveStateDir });
    const personaState = readUserGovernancePersona({ stateDir: effectiveStateDir });
    const effectivePersona = personaState.profile || inferPassiveUserPrior({ policy, stateDir: effectiveStateDir });
    const rec = composeGovernanceRecommendation({
      archetype: probe.archetype,
      traits: probe.traits,
      userPersona: effectivePersona,
      matchedSibling: probe.matchedSibling,
      detectedSignals: probe.signals,
      confidence: probe.confidence,
    });
    badge.recommendation = {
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
    };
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
    projectChange = {
      gitCtx,
      nextMode,
      nextProfile: rawProfile && rawProfile !== 'default' ? rawProfile : '',
      nextArchetype: rawArch,
      nextTraits: payload.traits !== undefined ? sanitizeProjectTraits(payload.traits) : undefined,
      nextGates: payload.gates !== undefined ? sanitizeProjectGates(payload.gates) : undefined,
      nextOverrideReason:
        typeof payload.overrideReason === 'string' ? payload.overrideReason.trim().slice(0, 200) : undefined,
    };
  } else if (typeof payload.commonDirKey === 'string' && payload.commonDirKey.trim() && (payload.mode === 'default' || !payload.mode)) {
    projectChange = { deleteKey: payload.commonDirKey.trim() };
  } else if (!updatesGlobal) {
    return { ok: false, error: 'missing_policy_update' };
  }

  const lockRes = saveGitWorkflowPolicyMutation((draft) => {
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
      delete draft.projects[projectChange.deleteKey];
    } else if (projectChange?.gitCtx) {
      const { gitCtx, nextMode } = projectChange;
      if (!nextMode || nextMode === 'default') {
        delete draft.projects[gitCtx.commonDirKey];
        const normRoot = normalizePolicyKey(gitCtx.mainRoot);
        if (normRoot && normRoot !== gitCtx.commonDirKey) {
          delete draft.projects[normRoot];
        }
      } else {
        const prevEntry = draft.projects[gitCtx.commonDirKey] || {};
        const nextLocalOnly = Array.isArray(payload.localOnlyPaths)
          ? sanitizeLocalOnlyPaths(payload.localOnlyPaths)
          : sanitizeLocalOnlyPaths(prevEntry.localOnlyPaths);
        const nextSanitizeExclude = Array.isArray(payload.sanitizeExclude)
          ? sanitizeExcludeList(payload.sanitizeExclude)
          : sanitizeExcludeList(prevEntry.sanitizeExclude);
        const resolvedProfile = projectChange.nextProfile || inferRepoProfileFromMode(nextMode);
        const resolvedArch = projectChange.nextArchetype || (isValidProjectArchetype(prevEntry.archetype) ? prevEntry.archetype : '');
        const resolvedTraits =
          projectChange.nextTraits !== undefined ? projectChange.nextTraits : sanitizeProjectTraits(prevEntry.traits);
        const resolvedGates =
          projectChange.nextGates !== undefined ? projectChange.nextGates : sanitizeProjectGates(prevEntry.gates);
        const resolvedReason =
          projectChange.nextOverrideReason !== undefined
            ? projectChange.nextOverrideReason
            : typeof prevEntry.overrideReason === 'string'
              ? prevEntry.overrideReason.trim().slice(0, 200)
              : '';
        draft.projects[gitCtx.commonDirKey] = {
          mode: nextMode,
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
  }, opts);

  if (!lockRes?.ok) {
    return {
      ok: false,
      error: lockRes?.error || 'policy_locked',
      retryable: lockRes?.retryable !== false,
    };
  }

  return getGitWorkflowStatus(payload, opts);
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
    default:
      return { ok: false, error: 'unknown_git_workflow_action' };
  }
}
