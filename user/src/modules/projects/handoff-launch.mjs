/**
 * Renderer-side Milestone Handoff & Serial Fork-and-Race Launcher
 * (`user/src/modules/projects/handoff-launch.mjs`).
 *
 * - Pure `verifyResourceSelectorScope` guarantees project/local-folder scope before native submission.
 * - `launchMilestoneHandoffChat` enforces preconditions, snapshots summaries `beforeIds`, handles
 *   outcome plumbing (`submitted` vs `scope_mismatch`/`nav_fail`/`submit_threw`), rolls back + restores
 *   unsent source draft ONLY on pre-submit failures, and surfaces `uncertain` on 4s postcondition timeout
 *   without ever double-submitting.
 * - `launchRaceContendersSerial` enforces a re-entrant input lock across Contender A -> B (-> C),
 *   applies I10 fail-soft model switching with 1-tick read-back verification (never clobbering drafts
 *   or aborting on unavailable model controls), binds each confirmed CID immediately, and aborts the
 *   remaining queue on any non-`created` status to prevent cross-contender CID theft.
 */
import { desktopRpc } from '../../../../studio/shared/rpc-client.mjs';

const RACE_EFFORT_NORM = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  extra: 'XHigh',
  'extra high': 'XHigh',
  max: 'Max',
};

function defaultDecodeFileUri(uri) {
  const s = String(uri || '').trim();
  if (!s) return '';
  if (!/^file:\/\//i.test(s)) return s;
  try {
    let p = decodeURIComponent(new URL(s).pathname);
    if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
    return p;
  } catch {
    return '';
  }
}

function isCaseInsensitivePlatform() {
  if (typeof process !== 'undefined' && typeof process.platform === 'string') {
    return process.platform === 'darwin' || process.platform === 'win32';
  }
  if (typeof navigator !== 'undefined') {
    return /Mac|Win/i.test(String(navigator.platform || navigator.userAgent || ''));
  }
  return false;
}

function normalizeFolderForCompare(rawPath, decodeFn = defaultDecodeFileUri) {
  const raw = String(rawPath || '').trim();
  if (!raw) return '';
  const decoded = /^file:\/\//i.test(raw) ? (decodeFn || defaultDecodeFileUri)(raw) : raw;
  const cleaned = String(decoded || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!cleaned) return '';
  return isCaseInsensitivePlatform() ? cleaned.toLowerCase() : cleaned;
}

function hasIndexKey(col, id) {
  if (!col || !id) return false;
  if (typeof col.has === 'function') return col.has(id);
  if (Array.isArray(col)) return col.includes(id);
  if (typeof col === 'object') return Object.prototype.hasOwnProperty.call(col, id);
  return false;
}

function sameModelOption(a, b) {
  if (!a || !b) return false;
  if (a.value !== undefined && b.value !== undefined && a.value === b.value) {
    if (a.customLabel || b.customLabel) return a.customLabel === b.customLabel;
    return true;
  }
  if (a.modelId && b.modelId && String(a.modelId).toLowerCase() === String(b.modelId).toLowerCase()) return true;
  if (a.label && b.label && String(a.label).toLowerCase() === String(b.label).toLowerCase()) return true;
  return false;
}

function parseHintTokens(rawHint) {
  const raw = String(rawHint || '').trim();
  if (!raw) return { raw: '', lower: '', baseLower: '', effort: null };
  const cleaned = raw.replace(/\s+/g, ' ');
  const m = cleaned.match(/^(.*?)\s*(?:\((Low|Medium|High|Extra High|XHigh|Extra|Max)\)|\b(Low|Medium|High|Extra High|XHigh|Extra|Max))\s*$/i);
  const rawEff = m ? String(m[2] || m[3] || '').toLowerCase() : '';
  const effort = rawEff ? RACE_EFFORT_NORM[rawEff] || null : null;
  const base = (m ? m[1] : cleaned).replace(/[()]/g, '').trim();
  return {
    raw: cleaned,
    lower: cleaned.toLowerCase(),
    baseLower: base.toLowerCase(),
    effort,
  };
}

function parseLabelEffortFallback(rawLabel) {
  const s = String(rawLabel || '').replace(/\s*\(Extra High\)\s*$/i, ' (XHigh)').trim();
  const m = s.match(/^(.*?)\s*\((Low|Medium|High|XHigh|Extra|Max)\)\s*$/i);
  const baseName = m ? m[1].trim() : s;
  const effort = m ? RACE_EFFORT_NORM[m[2].toLowerCase()] || m[2] : null;
  return { baseName, effort };
}

/**
 * Deterministically resolves a user model hint (e.g. `"claude-opus-5-5-high"`, `"Claude Opus 5.5 (High)"`,
 * `"Neon"`, `"Carbon"`) against live non-disabled Antigravity model options.
 */
export function matchModelOptionByHint(api, rawHint, modelApi = null) {
  if (!api || typeof api !== 'object') return null;
  const parsed = parseHintTokens(rawHint);
  if (!parsed.raw || parsed.lower === 'default' || parsed.lower === 'auto') return null;

  const usable = []
    .concat(Array.isArray(api.modelOptions) ? api.modelOptions : [])
    .concat(Array.isArray(api.customModels) ? api.customModels : [])
    .filter((o) => o && !o.disabled && !o.isDisabled && o.isAvailable !== false && o.label);
  if (usable.length === 0) return null;

  // 1. Exact modelId match
  const exactId = usable.find((o) => o.modelId && String(o.modelId).toLowerCase() === parsed.lower);
  if (exactId) return { opt: exactId, plannerOpt: null };

  // 2. Exact label match
  const exactLabel = usable.find((o) => String(o.label).trim().toLowerCase() === parsed.lower);
  if (exactLabel) return { opt: exactLabel, plannerOpt: null };

  const parseLbl =
    typeof modelApi?.parseModelLabelEffort === 'function' ? modelApi.parseModelLabelEffort : parseLabelEffortFallback;

  // 3. Family + effort match (or preferred variant when effort omitted)
  const candidates = usable.filter((o) => {
    const info = parseLbl(o.label);
    const hay = `${o.modelId || ''} ${o.label || ''} ${info.baseName || ''}`.toLowerCase();
    const tokens = parsed.baseLower.split(/[\s/_-]+/).filter(Boolean);
    return tokens.length > 0 && tokens.every((tok) => hay.includes(tok));
  });
  if (candidates.length === 0) return null;

  if (parsed.effort) {
    const effHit = candidates.find((o) => parseLbl(o.label).effort === parsed.effort);
    if (effHit) return { opt: effHit, plannerOpt: null };
  }
  const highHit = candidates.find((o) => parseLbl(o.label).effort === 'High');
  if (highHit) return { opt: highHit, plannerOpt: null };
  const medHit = candidates.find((o) => parseLbl(o.label).effort === 'Medium');
  return { opt: medHit || candidates[0], plannerOpt: null };
}

/**
 * I10 fail-soft model switch with precondition check and postcondition read-back verification.
 * Never throws, never auto-retries blindly, and never aborts or mutates composer drafts on mismatch.
 */
export async function trySwitchModelFailSoft(
  modelHint,
  {
    modelApi = null,
    discoverApi = null,
    applyOption = null,
    verifyWaitMs = 45,
  } = {}
) {
  const hint = String(modelHint || '').trim();
  if (!hint || /^(?:default|auto)$/i.test(hint)) {
    return { ok: true, status: 'default', switched: false, requested: '' };
  }

  const readApi = () => {
    if (typeof discoverApi === 'function') return discoverApi();
    return modelApi?.discoverModelSelectorApi?.() || modelApi?.buildReduxModelSelectorApi?.() || null;
  };

  let api = null;
  try {
    api = readApi();
  } catch {
    api = null;
  }
  if (!api || typeof api.setSelectedModel !== 'function') {
    return {
      ok: false,
      status: 'manual_required',
      switched: false,
      requested: hint,
      reason: 'model_selector_unavailable',
    };
  }

  const matched = matchModelOptionByHint(api, hint, modelApi);
  if (!matched || !matched.opt) {
    return {
      ok: false,
      status: 'manual_required',
      switched: false,
      requested: hint,
      actualLabel: api.selectedModel?.label || '',
      reason: 'model_not_found',
    };
  }

  if (sameModelOption(api.selectedModel, matched.opt)) {
    return {
      ok: true,
      status: 'already_selected',
      switched: true,
      requested: hint,
      appliedLabel: matched.opt.label,
      appliedModelId: matched.opt.modelId || '',
    };
  }

  try {
    if (typeof applyOption === 'function') {
      applyOption(api, matched.opt, matched.plannerOpt);
    } else if (typeof modelApi?.applyModelSelectionOption === 'function') {
      modelApi.applyModelSelectionOption(api, matched.opt, matched.plannerOpt);
    } else {
      api.setSelectedModel(matched.opt);
    }
  } catch (err) {
    return {
      ok: false,
      status: 'manual_required',
      switched: false,
      requested: hint,
      reason: 'model_dispatch_failed',
      detail: String(err?.message || err || ''),
    };
  }

  if (verifyWaitMs > 0) {
    await new Promise((r) => setTimeout(r, verifyWaitMs));
  }

  let afterApi = null;
  try {
    afterApi = readApi();
  } catch {
    afterApi = null;
  }
  if (afterApi && sameModelOption(afterApi.selectedModel, matched.opt)) {
    return {
      ok: true,
      status: 'switched',
      switched: true,
      requested: hint,
      appliedLabel: matched.opt.label,
      appliedModelId: matched.opt.modelId || '',
    };
  }

  return {
    ok: false,
    status: 'manual_required',
    switched: false,
    requested: hint,
    actualLabel: afterApi?.selectedModel?.label || '',
    reason: 'postcondition_mismatch',
  };
}

/**
 * Verifies `store.getState().newConvoResourceSelector` matches the target scope before auto-submitting.
 * Fails closed on any mismatch or missing ad-hoc folder lock so a handoff never lands in the wrong project.
 */
export function verifyResourceSelectorScope(sel, { projectId = '', repoRoot = '', decodeFileUriToPath = null } = {}) {
  if (!sel || typeof sel !== 'object') {
    return { ok: false, reason: 'missing_resource_selector' };
  }
  if (sel.isMagicWorkspaceSelected === true) {
    return { ok: false, reason: 'magic_workspace_selected' };
  }
  const pid = String(projectId || '').trim();
  if (pid) {
    if (sel.isPseudoProjectSelected === true) {
      return { ok: false, reason: 'pseudo_project_selected' };
    }
    if (sel.lastSelectedProjectId !== pid) {
      return { ok: false, reason: 'project_id_mismatch' };
    }
    return { ok: true };
  }

  // Non-project / ad-hoc conversation: require clean unpinned project state AND exact folder match
  if (sel.lastSelectedProjectId && sel.isPseudoProjectSelected !== true) {
    return { ok: false, reason: 'sticky_project_selected' };
  }
  const localSel = sel.lastLocalSelection;
  if (localSel && typeof localSel === 'object' && localSel.kind === 'project') {
    return { ok: false, reason: 'local_selection_is_project' };
  }
  const targetFolder = normalizeFolderForCompare(repoRoot, decodeFileUriToPath || defaultDecodeFileUri);
  const localRaw =
    localSel && typeof localSel === 'object'
      ? localSel.path || localSel.uri || localSel.folderPath || localSel.workspaceFolderAbsoluteUri || ''
      : '';
  const selectedFolder = normalizeFolderForCompare(localRaw, decodeFileUriToPath || defaultDecodeFileUri);
  if (!targetFolder || !selectedFolder || selectedFolder !== targetFolder) {
    return { ok: false, reason: 'local_folder_mismatch' };
  }
  return { ok: true };
}

function extractSummarySearchText(sum) {
  if (!sum || typeof sum !== 'object') return '';
  return [
    sum.title,
    sum.summary,
    sum.firstUserMessage,
    sum.lastUserMessage,
    sum.trajectoryMetadata?.title,
    sum.trajectoryMetadata?.firstUserMessage,
  ]
    .filter((v) => typeof v === 'string' && v.trim())
    .join(' ');
}

export function createHandoffLaunchHelper(deps) {
  const {
    rtState,
    hooks,
    modelApi = null,
    activeReactFiber,
    getActiveCascadeId,
    decodeFileUriToPath,
    resolveProjectsStoreAndBindings,
    collectNativeProjects,
    startNewChatInProject,
    openConversationFromProject,
  } = deps;

  let serialLaunchInFlight = false;

  function readLiveComposerDraft() {
    if (typeof document === 'undefined') return '';
    const box =
      document.getElementById('antigravity.agentSidePanelInputBox') ||
      document.querySelector('[data-testid="conversation-view"] [data-testid="agent-input-box"]');
    const editor = box?.querySelector?.('[data-lexical-editor="true"]');
    if (!editor) return '';
    return String(editor.textContent || '')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .trim();
  }

  function findInputContextOnBox(box) {
    if (!box || typeof activeReactFiber !== 'function') return null;
    let f = activeReactFiber(box);
    for (let d = 0; f && d < 40; d += 1, f = f.return) {
      const mp = f.memoizedProps;
      if (mp && mp.inputBoxRef && mp.inputBoxRef.current) return { inputBoxRef: mp.inputBoxRef };
      for (let dep = f.dependencies?.firstContext; dep; dep = dep.next) {
        const val = dep.memoizedValue;
        if (val && val.inputBoxRef && val.inputBoxRef.current) return val;
      }
    }
    return null;
  }

  function resolveActiveConversationContext(cidOverride = '') {
    const { store, bindings } = resolveProjectsStoreAndBindings();
    const rPath = bindings?.router?.state?.location?.pathname || '';
    const winPath = typeof window !== 'undefined' && window.location ? String(window.location.pathname || '') : '';
    const routeMatch = (rPath || winPath).match(/^\/c\/([^/?#]+)/);
    const cid = String(cidOverride || (routeMatch ? decodeURIComponent(routeMatch[1]) : '') || getActiveCascadeId() || '').trim();

    const state = store && typeof store.getState === 'function' ? store.getState() : null;
    const summaries = state?.trajectorySummaries?.summaries || {};
    const sum = cid ? summaries[cid] : null;
    const allProjects = collectNativeProjects() || [];

    let pid = '';
    if (sum) {
      pid = String((sum.trajectoryMetadata && sum.trajectoryMetadata.projectId) || sum.projectId || '');
      if ((!pid || pid === 'outside-of-project') && cid && state) {
        const byProject = state.trajectorySummaries?.indexes?.byProject;
        if (byProject && typeof byProject === 'object') {
          for (const [candPid, rawIds] of Object.entries(byProject)) {
            if (!candPid || candPid === 'outside-of-project') continue;
            if (hasIndexKey(rawIds, cid)) {
              pid = candPid;
              break;
            }
          }
        }
      }
    }

    let project = pid && pid !== 'outside-of-project' ? allProjects.find((p) => p.id === pid) || null : null;
    let repoRoot = project?.dirPath || '';

    if (sum) {
      const wsList = (sum.workspaces || []).concat((sum.trajectoryMetadata && sum.trajectoryMetadata.workspaces) || []);
      const rawUris = ((sum.trajectoryMetadata && sum.trajectoryMetadata.workspaceUris) || []).concat(
        wsList.map((ws) => ws && (ws.workspaceFolderAbsoluteUri || ws.uri || ws))
      );
      for (const rawUri of rawUris) {
        if (typeof rawUri !== 'string' || !rawUri.trim()) continue;
        const decoded = (decodeFileUriToPath || defaultDecodeFileUri)(rawUri).replace(/\/+$/, '');
        if (!decoded) continue;
        if (!repoRoot) repoRoot = decoded;
        if (!project) {
          const normDecoded = normalizeFolderForCompare(decoded, decodeFileUriToPath);
          project =
            allProjects.find((p) => p.dirPath && normalizeFolderForCompare(p.dirPath, decodeFileUriToPath) === normDecoded) ||
            null;
          if (project) break;
        }
      }
    }

    let activeModelLabel = '';
    let activeModelId = '';
    try {
      const mApi = modelApi?.discoverModelSelectorApi?.() || modelApi?.buildReduxModelSelectorApi?.() || null;
      if (mApi?.selectedModel) {
        activeModelLabel = String(mApi.selectedModel.label || '').trim();
        activeModelId = String(mApi.selectedModel.modelId || '').trim();
      }
    } catch {}

    return {
      cid,
      projectId: project?.id || '',
      projectName: project?.name || '',
      repoRoot: repoRoot || project?.dirPath || '',
      composerDraft: readLiveComposerDraft(),
      title: String((sum?.annotations && sum.annotations.title) || sum?.summary || '').trim(),
      archived: Boolean(sum?.annotations && sum.annotations.archived),
      activeModelLabel,
      activeModelId,
    };
  }

  function listAvailableRaceModels() {
    const api = modelApi?.discoverModelSelectorApi?.() || modelApi?.buildReduxModelSelectorApi?.() || null;
    if (!api) return [];
    const usable = []
      .concat(Array.isArray(api.modelOptions) ? api.modelOptions : [])
      .concat(Array.isArray(api.customModels) ? api.customModels : [])
      .filter((o) => o && !o.disabled && !o.isDisabled && o.isAvailable !== false && o.label);
    const parseLbl =
      typeof modelApi?.parseModelLabelEffort === 'function' ? modelApi.parseModelLabelEffort : parseLabelEffortFallback;
    const seen = new Set();
    const out = [];
    for (const opt of usable) {
      const key = String(opt.modelId || opt.label).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const parsed = parseLbl(opt.label);
      out.push({
        label: String(opt.label),
        modelId: String(opt.modelId || ''),
        family: parsed.baseName || String(opt.label),
        effort: parsed.effort || '',
        isSelected: sameModelOption(api.selectedModel, opt),
      });
    }
    return out;
  }

  async function launchMilestoneHandoffChat({
    projectId = '',
    repoRoot = '',
    prompt = '',
    expectedFromCid = '',
    modelHint = '',
    postconditionTimeoutMs = 4000,
    pollIntervalMs = 120,
    navTimeoutMs = 6000,
    skipRunningCheck = false,
    excludeIds = null,
    beforeSubmit = null,
    matchToken = '',
    skipAutoNavigateOnSuccess = false,
    bypassSerialLock = false,
  } = {}) {
    if (!bypassSerialLock && serialLaunchInFlight) {
      return { ok: false, status: 'failed', phase: 'precondition', error: 'race_launch_in_progress' };
    }
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) {
      return { ok: false, status: 'failed', phase: 'precondition', error: 'empty_prompt' };
    }
    if (!skipRunningCheck && typeof document !== 'undefined') {
      const cancelBtns = document.querySelectorAll('.agy-composer-footer button[data-testid="input-cancel-button"]');
      for (const btn of cancelBtns) {
        if (btn.closest?.('[data-side-panel-composer], [data-testid="subagent-tab-composer"]')) continue;
        if (!btn.hidden && btn.style?.display !== 'none') {
          return { ok: false, status: 'failed', phase: 'precondition', error: 'composer_running' };
        }
      }
    }

    const { store, bindings } = resolveProjectsStoreAndBindings();
    const targetPid = String(projectId || '').trim();
    const targetProj = targetPid ? (collectNativeProjects() || []).find((p) => p.id === targetPid) || null : null;
    if (targetPid && !targetProj) {
      return { ok: false, status: 'failed', phase: 'precondition', error: 'project_not_found' };
    }

    const fromCid = String(expectedFromCid || getActiveCascadeId() || '').trim();
    const beforeIds = new Set(Object.keys((store && store.getState?.()?.trajectorySummaries?.summaries) || {}));
    if (excludeIds) {
      for (const ex of excludeIds) {
        if (ex) beforeIds.add(String(ex));
      }
    }
    const savedDraft = readLiveComposerDraft();

    const rollbackToSource = async () => {
      if (rtState?.disposed) return;
      if (fromCid) openConversationFromProject(fromCid);
      if (!savedDraft || typeof document === 'undefined') return;
      const deadline = Date.now() + 1200;
      while (Date.now() < deadline && !rtState?.disposed) {
        const box = document.getElementById('antigravity.agentSidePanelInputBox');
        const editor = box?.querySelector?.('[data-lexical-editor="true"]');
        if (box && editor) {
          const curText = String(editor.textContent || '')
            .replace(/[\u200B-\u200D\uFEFF]/g, '')
            .trim();
          if (!curText) {
            const ctx = findInputContextOnBox(box);
            if (ctx && typeof hooks?.setComposerText === 'function') {
              hooks.setComposerText(ctx, savedDraft);
            } else {
              editor.textContent = savedDraft;
            }
          }
          break;
        }
        await new Promise((r) => setTimeout(r, 60));
      }
    };

    let scopePassed = false;
    const outcome = await new Promise((resolve) => {
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(guardTimer);
        resolve(res);
      };
      const guardTimer = setTimeout(() => {
        done(
          scopePassed
            ? { phase: 'submit_timeout', error: 'launch_timeout_after_scope' }
            : { phase: 'nav_fail', error: 'launch_timeout' }
        );
      }, Math.max(100, Number(navTimeoutMs) || 6000));

      const cleanModelHint = String(modelHint || '').trim();
      const effectiveBeforeSubmit =
        typeof beforeSubmit === 'function'
          ? beforeSubmit
          : cleanModelHint
            ? async () => {
                await trySwitchModelFailSoft(cleanModelHint, { modelApi, verifyWaitMs: 45 });
              }
            : null;

      startNewChatInProject(targetProj || null, cleanPrompt, [], [], null, {
        ...(effectiveBeforeSubmit ? { beforeSubmit: effectiveBeforeSubmit } : {}),
        scopeGuard: () => {
          if (settled) return { ok: false, reason: 'launch_cancelled' };
          const sel = store && typeof store.getState === 'function' ? store.getState()?.newConvoResourceSelector : null;
          const res = verifyResourceSelectorScope(sel, {
            projectId: targetPid,
            repoRoot,
            decodeFileUriToPath,
          });
          if (res?.ok) scopePassed = true;
          return res;
        },
        onOutcome: (ev) => done(ev || { phase: 'nav_fail', error: 'unknown_outcome' }),
      });
    });

    if (outcome.phase === 'submit_timeout') {
      return {
        ok: false,
        status: 'uncertain',
        phase: 'submit_timeout',
        error: outcome.error || 'launch_timeout_after_scope',
      };
    }

    if (outcome.phase !== 'submitted') {
      await rollbackToSource();
      return {
        ok: false,
        status: 'failed',
        phase: outcome.phase || 'nav_fail',
        error: outcome.error || outcome.phase || 'handoff_launch_failed',
      };
    }

    // Submitted cleanly: wait up to 4s for postcondition read-back (route /c/<newCid> or beforeIds diff); NEVER auto-resubmit!
    const deadline = Date.now() + Math.max(20, Number(postconditionTimeoutMs) || 4000);
    const stepMs = Math.max(10, Number(pollIntervalMs) || 120);
    const cleanToken = String(matchToken || '').trim().toLowerCase();
    let newCid = '';
    while (Date.now() < deadline && !rtState?.disposed) {
      const curPath =
        bindings?.router?.state?.location?.pathname ||
        (typeof window !== 'undefined' && window.location ? String(window.location.pathname || '') : '');
      const routeMatch = curPath.match(/^\/c\/([^/?#]+)/);
      const routeCid = routeMatch ? decodeURIComponent(routeMatch[1]) : '';
      const summaries =
        (store && typeof store.getState === 'function' ? store.getState()?.trajectorySummaries?.summaries : null) || {};
      const addedIds = Object.keys(summaries).filter((id) => !beforeIds.has(id) && id !== fromCid);

      // Prefer exact route match when a new conversation has been navigated to
      if (routeCid && !beforeIds.has(routeCid) && routeCid !== fromCid) {
        newCid = routeCid;
        break;
      }
      if (addedIds.length === 1) {
        newCid = addedIds[0];
        break;
      }
      if (addedIds.length > 1 && cleanToken) {
        const matchedByToken = addedIds.find((id) =>
          extractSummarySearchText(summaries[id]).toLowerCase().includes(cleanToken)
        );
        if (matchedByToken) {
          newCid = matchedByToken;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, stepMs));
    }

    if (!newCid) {
      return {
        ok: false,
        status: 'uncertain',
        phase: 'submitted',
        error: 'postcondition_timeout',
      };
    }

    if (!skipAutoNavigateOnSuccess) {
      const activePath =
        bindings?.router?.state?.location?.pathname ||
        (typeof window !== 'undefined' && window.location ? String(window.location.pathname || '') : '');
      if (!activePath.includes(`/c/${newCid}`)) {
        openConversationFromProject(newCid);
      }
    }
    return {
      ok: true,
      status: 'created',
      newConversationId: newCid,
      projectId: targetPid,
    };
  }

  /**
   * Serially launches 2–3 Fork & Race contenders in a single window under an exclusive input lock:
   * Contender A (switch model fail-soft -> submit -> confirm CID -> bind) -> Contender B -> ...
   * Aborts remaining contenders on any non-`created` result to eliminate CID theft, and restores
   * the user's original default model only after the final contender CID is confirmed.
   */
  async function launchRaceContendersSerial({
    raceId = '',
    projectId = '',
    repoRoot = '',
    contenders = [],
    bindContenderCid = null,
    onProgress = null,
    postconditionTimeoutMs = 5000,
    pollIntervalMs = 100,
    navTimeoutMs = 7000,
    betweenLaunchDelayMs = 200,
    verifyModelWaitMs = 45,
    requireIdleBeforeFirst = false,
  } = {}) {
    if (serialLaunchInFlight) {
      return { ok: false, error: 'race_launch_in_progress', raceId, results: [], manualModelWarnings: [] };
    }
    const list = Array.isArray(contenders) ? contenders : [];
    if (list.length === 0) {
      return { ok: false, error: 'empty_contenders', raceId, results: [], manualModelWarnings: [] };
    }

    serialLaunchInFlight = true;
    const results = [];
    const manualModelWarnings = [];
    const launchedCids = new Set();
    let anyModelSwitched = false;
    let origModelOpt = null;

    try {
      const initApi = modelApi?.discoverModelSelectorApi?.() || modelApi?.buildReduxModelSelectorApi?.() || null;
      if (initApi?.selectedModel) {
        origModelOpt = { ...initApi.selectedModel };
      }

      let lastFromCid = String(getActiveCascadeId?.() || '').trim();

      for (let i = 0; i < list.length; i += 1) {
        const contender = list[i];
        const contenderId = String(contender?.id || `c${i + 1}`);
        const label = String(contender?.label || contenderId);
        const modelHint = String(contender?.modelHint || '').trim();
        const prompt = String(contender?.briefPrompt || contender?.prompt || '').trim();

        try {
          onProgress?.({ phase: 'launching', index: i, total: list.length, contenderId, label, modelHint });
        } catch {}

        let modelSwitch = { ok: true, status: 'default', switched: false, requested: '' };
        const needsModelAction = Boolean(modelHint || (anyModelSwitched && origModelOpt));
        const launchRes = await launchMilestoneHandoffChat({
          projectId,
          repoRoot,
          prompt,
          expectedFromCid: lastFromCid,
          postconditionTimeoutMs,
          pollIntervalMs,
          navTimeoutMs,
          skipRunningCheck: i > 0 || !requireIdleBeforeFirst,
          excludeIds: launchedCids,
          matchToken: contender?.branch || raceId,
          skipAutoNavigateOnSuccess: i < list.length - 1,
          bypassSerialLock: true,
          beforeSubmit: needsModelAction
            ? async () => {
                if (modelHint) {
                  modelSwitch = await trySwitchModelFailSoft(modelHint, {
                    modelApi,
                    verifyWaitMs: verifyModelWaitMs,
                  });
                  if (modelSwitch.switched && modelSwitch.status === 'switched') {
                    anyModelSwitched = true;
                  }
                } else if (anyModelSwitched && origModelOpt) {
                  // P1.2: Prevent prior contender's model from leaking onto a default-model contender
                  const restoreHint = origModelOpt.modelId || origModelOpt.label || '';
                  const restored = await trySwitchModelFailSoft(restoreHint, {
                    modelApi,
                    verifyWaitMs: verifyModelWaitMs,
                  });
                  if (restored.ok) {
                    modelSwitch = {
                      ok: true,
                      status: 'default',
                      restoredDefault: true,
                      switched: false,
                      requested: '',
                      appliedLabel: restored.appliedLabel || origModelOpt.label || '',
                    };
                  } else {
                    modelSwitch = {
                      ok: false,
                      status: 'manual_required',
                      switched: false,
                      requested: origModelOpt.label || restoreHint,
                      actualLabel: restored.actualLabel || '',
                      reason: 'default_restore_mismatch',
                    };
                  }
                }
              }
            : null,
        });

        if (modelSwitch.status === 'manual_required') {
          manualModelWarnings.push({
            contenderId,
            label,
            requested: modelSwitch.requested || modelHint,
            actualLabel: modelSwitch.actualLabel || '',
            reason: modelSwitch.reason || 'manual_required',
          });
        }

        if (!launchRes.ok || launchRes.status !== 'created' || !launchRes.newConversationId) {
          results.push({
            contenderId,
            label,
            modelHint,
            ok: false,
            status: launchRes.status || 'failed',
            error: launchRes.error || 'launch_failed',
            cid: '',
            modelSwitch,
          });
          // P1.5: Abort remaining contenders immediately on any non-created status to prevent CID theft
          for (let j = i + 1; j < list.length; j += 1) {
            const rem = list[j];
            results.push({
              contenderId: String(rem?.id || `c${j + 1}`),
              label: String(rem?.label || ''),
              modelHint: String(rem?.modelHint || ''),
              ok: false,
              status: 'skipped_after_prior_failure',
              error: 'aborted_after_prior_contender_failure',
              cid: '',
              modelSwitch: { ok: true, status: 'skipped', switched: false, requested: '' },
            });
          }
          break;
        }

        const newCid = launchRes.newConversationId;
        launchedCids.add(newCid);
        lastFromCid = newCid;

        let bindOk = false;
        let bindError = '';
        try {
          const bindFn =
            typeof bindContenderCid === 'function'
              ? bindContenderCid
              : desktopRpc.isAvailable()
                ? (payload) => desktopRpc.call('bindRaceContenderCid', payload, { timeoutMs: 8000 })
                : null;
          if (bindFn) {
            const bRes = await bindFn({ raceId, contenderId, cid: newCid });
            bindOk = Boolean(bRes?.ok);
            if (!bindOk) bindError = String(bRes?.error || 'bind_failed');
          }
        } catch (err) {
          bindError = String(err?.message || err || 'bind_failed');
        }

        results.push({
          contenderId,
          label,
          modelHint,
          ok: true,
          status: 'created',
          cid: newCid,
          bound: bindOk,
          ...(bindError ? { bindError } : {}),
          modelSwitch,
        });

        try {
          onProgress?.({
            phase: 'bound',
            index: i,
            total: list.length,
            contenderId,
            label,
            cid: newCid,
            bound: bindOk,
            modelSwitch,
          });
        } catch {}

        if (i < list.length - 1 && betweenLaunchDelayMs > 0 && !rtState?.disposed) {
          await new Promise((r) => setTimeout(r, betweenLaunchDelayMs));
        }
      }

      const createdCount = results.filter((r) => r.ok && r.cid).length;
      return {
        ok: createdCount === list.length,
        partial: createdCount > 0 && createdCount < list.length,
        raceId,
        results,
        manualModelWarnings,
      };
    } finally {
      // Restore original default model in finally so exceptions mid-loop never leave global model switched (P1.2)
      if (anyModelSwitched && origModelOpt && !rtState?.disposed) {
        try {
          const curApi = modelApi?.discoverModelSelectorApi?.() || modelApi?.buildReduxModelSelectorApi?.() || null;
          if (curApi && !sameModelOption(curApi.selectedModel, origModelOpt)) {
            if (typeof modelApi?.applyModelSelectionOption === 'function') {
              modelApi.applyModelSelectionOption(curApi, origModelOpt, null);
            } else if (typeof curApi.setSelectedModel === 'function') {
              curApi.setSelectedModel(origModelOpt);
            }
          }
        } catch {}
      }
      serialLaunchInFlight = false;
    }
  }

  return {
    resolveActiveConversationContext,
    listAvailableRaceModels,
    launchMilestoneHandoffChat,
    launchRaceContendersSerial,
    isRaceLaunchInFlight: () => serialLaunchInFlight,
  };
}
