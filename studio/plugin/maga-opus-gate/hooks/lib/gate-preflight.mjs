import { findGitRootSync, inspectGitSummary, pruneDirFiles, resolveEffectiveGateMode, resolveEffectiveGitRoot, sanitizePathDisplay, sanitizePromptText, sha1Short } from './git-landing.mjs';
import { evaluateQuotaPolicy, isSelfOrHigherModel, loadPrefs, resolvePaths, resolveQuotaSnapshot } from './quota-probe.mjs';
import { applyAuditBaselineSnapshot, buildProposalRecord, computeAttribution, persistConvState, removeProposalFile, writeProposalFile } from './proposal-builder.mjs';
import { getSafeCid, loadConvState } from './conversation-state.mjs';

const VALID_KINDS = new Set(['plan', 'risk', 'debug', 'stop', 'review']);

/**
 * Evaluate a model-initiated semantic checkpoint request before calling `swarm`.
 * Enforces user mode (`off`/`semi`/`auto`), checkpoint switches, quota thresholds & per-session auto cap.
 */
export function evaluatePreflight(params, opts, isChildConversation) {
  const rawKind = String(params?.kind || '').trim().toLowerCase();
  const kind = VALID_KINDS.has(rawKind) ? rawKind : 'review';

  const { stateDir, conversationsDir, prefsFile, quotaFile, proposalsDir, pluginDataDir } = resolvePaths(opts);
  const basePrefs = loadPrefs(prefsFile);
  if (basePrefs.opusGateMode === 'off') {
    return { action: 'skip', reason: 'mode_off', mode: 'off' };
  }
  const effectiveCwd = params?.cwd || opts?.cwd || '';
  const effectiveGate = resolveEffectiveGateMode(basePrefs, effectiveCwd, stateDir);
  if (effectiveGate.mode === 'off') {
    return {
      action: 'skip',
      reason: effectiveGate.source === 'project' ? 'project_mode_off' : 'mode_off',
      mode: 'off',
    };
  }
  const prefs =
    effectiveGate.mode !== basePrefs.opusGateMode ? { ...basePrefs, opusGateMode: effectiveGate.mode } : basePrefs;
  if (isSelfOrHigherModel(prefs.opusGateModel, params?.model)) {
    return { action: 'skip', reason: 'already_self_or_higher', reviewerModel: prefs.opusGateModel };
  }

  const cpEnabled =
    kind === 'review' ? prefs.opusGateCheckpoints.stop !== false : prefs.opusGateCheckpoints[kind] !== false;
  if (!cpEnabled) {
    return { action: 'skip', reason: 'checkpoint_disabled', kind, mode: prefs.opusGateMode };
  }

  const cid = getSafeCid(params?.cid);
  if (cid && isChildConversation(cid, params, { conversationsDir })) {
    return { action: 'skip', reason: 'subagent_conversation', kind, mode: prefs.opusGateMode };
  }
  const { convFile, touchLogFile, conv, hadLog } = loadConvState(pluginDataDir, cid);
  const now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
  const quota = resolveQuotaSnapshot(quotaFile);
  const quotaPolicy = evaluateQuotaPolicy(prefs, quota, { currentModelName: params?.model });

  const reasonText = sanitizePromptText(params?.reason || '', 220) || `Semantic ${kind} checkpoint`;
  const fileList = (Array.isArray(params?.files) ? params.files : String(params?.files || '').split(','))
    .map((s) => sanitizePathDisplay(s))
    .filter(Boolean)
    .slice(0, 10);
  const semanticHash = sha1Short(`${kind}|${reasonText}|${fileList.join(',')}`);
  const recommendedModelId = quotaPolicy.recommendedModelId;
  const proposalPublished = Boolean(cid);
  const effectiveGitRoot = resolveEffectiveGitRoot(conv.touchedAbsFiles, effectiveCwd);

  const writeSemanticProposal = () => {
    if (!cid) return;
    writeProposalFile(
      proposalsDir,
      cid,
      buildProposalRecord({
        kind,
        source: 'semantic',
        reason: reasonText,
        diffHash: semanticHash,
        changedFiles: conv.touchedAbsFiles.length,
        highRiskFiles: kind === 'plan' ? [] : fileList,
        planFiles: kind === 'plan' ? fileList : [],
        worktreeRoot: effectiveGitRoot,
        conv,
        quota,
        quotaPolicy,
        now,
      })
    );
  };

  const preflightBase = () => ({
    kind,
    reviewerModel: quotaPolicy.reviewerModel,
    workerName: quotaPolicy.workerName,
    quotaPool: quotaPolicy.quotaPool,
    recommendedTier: 'high',
    recommendedModelId,
    dispatchTool: quotaPolicy.reviewerModel === 'codex' ? 'codex_review' : 'swarm',
    ...(quotaPolicy.reviewerModel === 'codex'
      ? { dispatchGuidance: 'Invoke the read-only codex_review MCP tool from maga-codex (do NOT call swarm).' }
      : {}),
    fallbackAvailable: Boolean(quotaPolicy.fallbackAvailable),
    fallbackModel: quotaPolicy.fallbackModel || '',
    fallbackModelId: quotaPolicy.fallbackModelId || '',
    pool5hPct: quotaPolicy.pool5hPct,
    poolWeeklyPct: quotaPolicy.poolWeeklyPct,
    claude5hPct: quota.claude5hPct,
    claudeWeeklyPct: quota.claudeWeeklyPct,
    gemini5hPct: quota.gemini5hPct,
    geminiWeeklyPct: quota.geminiWeeklyPct,
  });

  if (prefs.opusGateMode === 'auto') {
    if (cid && conv.lastAutoSemanticHash === semanticHash) {
      if (hadLog) persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      return { action: 'skip', reason: 'already_audited', mode: 'auto', kind };
    }
    if (quotaPolicy.healthy && conv.autoCalls < prefs.opusGateMaxAutoPerSession) {
      conv.autoCalls += 1;
      conv.lastAutoSemanticHash = semanticHash;
      persistConvState(convFile, conv, touchLogFile, pluginDataDir);
      if (cid) removeProposalFile(proposalsDir, cid);
      return {
        action: 'run_swarm',
        mode: 'auto',
        ...preflightBase(),
        fallbackFrom: quotaPolicy.fallbackFrom || '',
        fallbackReason: quotaPolicy.fallbackReason || '',
        autoCallsUsed: conv.autoCalls,
        autoCallsMax: prefs.opusGateMaxAutoPerSession,
      };
    }

    const downgradedReason = !quotaPolicy.healthy ? 'quota_blocked' : 'auto_cap_reached';
    writeSemanticProposal();
    conv.lastSuggestedSemanticHash = semanticHash;
    persistConvState(convFile, conv, touchLogFile, pluginDataDir);
    return {
      action: 'propose',
      mode: 'auto',
      downgradedReason,
      ...preflightBase(),
      quotaBlocked: !quotaPolicy.healthy,
      proposalPublished,
    };
  }

  if (cid && conv.lastSuggestedSemanticHash !== semanticHash) {
    writeSemanticProposal();
    conv.lastSuggestedSemanticHash = semanticHash;
    persistConvState(convFile, conv, touchLogFile, pluginDataDir);
  } else if (hadLog) {
    persistConvState(convFile, conv, touchLogFile, pluginDataDir);
  }
  return {
    action: 'propose',
    mode: 'semi',
    ...preflightBase(),
    quotaBlocked: !quotaPolicy.healthy,
    proposalPublished,
  };
}

/**
 * Clear pending proposals & snapshot current risk/stop baseline after an Opus review completes.
 * Prevents immediate post-review coordinator fix-ups from re-triggering stale pills.
 */
export function clearGateState(params = {}, opts = {}) {
  const cid = getSafeCid(params?.cid);
  if (!cid) return { ok: false, error: 'invalid_cid' };

  const { proposalsDir, pluginDataDir } = resolvePaths(opts);
  const { convFile, touchLogFile, conv } = loadConvState(pluginDataDir, cid);
  conv.activeReviewWorker = '';

  const effectiveGitRoot = findGitRootSync(params?.dir || '') || resolveEffectiveGitRoot(conv.touchedAbsFiles, '');
  const git =
    opts.gitSummary || (effectiveGitRoot ? inspectGitSummary(effectiveGitRoot, { includeBranchDiff: true }) : null);
  let attr = null;
  if (git) {
    if (!git.gitRoot && effectiveGitRoot) git.gitRoot = effectiveGitRoot;
    attr = computeAttribution(conv, git, { injectedSummary: Boolean(opts.gitSummary) });
  }
  applyAuditBaselineSnapshot(conv, convFile, touchLogFile, pluginDataDir, proposalsDir, cid, effectiveGitRoot, git, attr);
  pruneDirFiles(proposalsDir);
  return {
    ok: true,
    cid,
    clearedProposal: true,
    worktreeRoot: effectiveGitRoot || '',
  };
}
