/**
 * Model catalog & selection helpers for Remote Tap.
 * Zero MutationObserver, zero DOM mutations.
 */
import { sanitizeSlashCommands, toJsonSafe } from './remote-tap-helpers.mjs';

const EFFORT_LABEL_RE = /^(.*?)\s*\((Low|Medium|High|XHigh|Extra|Max)\)\s*$/i;
const EFFORT_NORM = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', extra: 'XHigh', max: 'Max' };
const EFFORT_DISPLAY = { XHigh: 'Extra' };

export function parseEffortSuffix(rawLabel) {
  const normalized = String(rawLabel || '')
    .replace(/编排器\s*\(([^)]+)\)/g, 'Orchestrator ($1)')
    .replace(/\s*\(Extra High\)\s*$/i, ' (XHigh)');
  const m = normalized.match(EFFORT_LABEL_RE);
  const baseName = m ? m[1].trim() : normalized.trim();
  const effort = m ? EFFORT_NORM[m[2].toLowerCase()] || m[2] : null;
  return { baseName, effort };
}

export function formatDisplayEffort(effort) {
  return (effort && EFFORT_DISPLAY[effort]) || effort || '';
}

export function readReduxModelOptions(st) {
  const cfgData = st?.userStatus?.cascadeModelConfigData || null;
  const rawCfgs = Array.isArray(cfgData?.clientModelConfigs) ? cfgData.clientModelConfigs : [];
  const modelOptions = [];
  for (const c of rawCfgs) {
    if (!c || !c.label) continue;
    const val = c.modelOrAlias?.choice ? c.modelOrAlias.choice.value : c.value;
    if (val === undefined || val === null) continue;
    modelOptions.push({
      label: String(c.label),
      value: val,
      modelId: String(c.modelId || ''),
      disabled: Boolean(c.disabled),
      customLabel: '',
    });
  }
  const rawCustom = Array.isArray(st?.customModels?.models)
    ? st.customModels.models
    : Array.isArray(st?.customModels)
      ? st.customModels
      : [];
  const customModels = [];
  for (const c of rawCustom) {
    if (!c || !c.label || c.value === undefined || c.value === null) continue;
    customModels.push({
      label: String(c.label),
      value: c.value,
      modelId: String(c.modelId || ''),
      disabled: Boolean(c.disabled),
      customLabel: String(c.label),
    });
  }
  return { modelOptions, customModels };
}

export function createTapModelController({
  modelApi,
  locateHandles,
  safeCall,
  discoverSlashCommandItems,
  uuidRe,
}) {
  function normalizeModelCatalog(store, cid = '') {
    const st = safeCall(() => store.getState()) || {};
    const api = safeCall(() => modelApi?.discoverModelSelectorApi?.()) || null;
    const familiesOut = [];
    const ms = st.modelSelection || {};
    const convPick = (cid && ms.byConversation && ms.byConversation[cid]) || ms.default || null;
    const convOrch =
      cid && ms.orchestratorByConversation && ms.orchestratorByConversation[cid] !== undefined
        ? ms.orchestratorByConversation[cid]
        : ms.orchestratorByConversation?.[''];

    let fallbackSelected = null;

    if (api && typeof modelApi?.buildModelCatalog === 'function') {
      const cat = safeCall(() => modelApi.buildModelCatalog(api));
      if (cat && (Array.isArray(cat.primaryFamilies) || Array.isArray(cat.moreFamilies))) {
        const pushFamily = (fam, group) => {
          if (!fam || !Array.isArray(fam.variants) || !fam.variants.length) return;
          const variants = [];
          for (const v of fam.variants) {
            const opt = v?.opt;
            if (!opt || opt.disabled || opt.value === undefined || opt.value === null) continue;
            const plannerOpt = v.plannerOpt || null;
            const effort = v.effort || null;
            variants.push({
              effort,
              displayEffort: formatDisplayEffort(effort),
              label: String(plannerOpt?.label || opt.label || fam.baseName),
              value: toJsonSafe(opt.value),
              customLabel: String(opt.customLabel || ''),
              plannerValue: plannerOpt && plannerOpt.value !== undefined ? toJsonSafe(plannerOpt.value) : null,
              modelId: String(plannerOpt?.modelId || opt.modelId || ''),
            });
          }
          if (variants.length > 0) {
            familiesOut.push({
              baseName: String(fam.baseName || variants[0].label),
              group,
              isOrchestrator: Boolean(fam.isOrchestratorFamily || group === 'orch'),
              variants,
            });
          }
        };
        for (const f of cat.primaryFamilies || []) pushFamily(f, 'primary');
        for (const entry of cat.moreFamilies || []) {
          pushFamily(entry?.fam || entry, entry?.group === 'orch' ? 'orch' : 'other');
        }
        if (cat.activeFamily && cat.activeVariant?.opt) {
          const ao = cat.activeVariant.opt;
          const ap = cat.activeVariant.plannerOpt || null;
          const eff = cat.activeVariant.effort || null;
          fallbackSelected = {
            label: String(ap?.label || ao.label || cat.activeFamily.baseName),
            baseName: String(cat.activeFamily.baseName || ''),
            effort: eff,
            displayEffort: formatDisplayEffort(eff),
            value: toJsonSafe(ao.value),
            customLabel: String(ao.customLabel || ''),
            modelId: String(ap?.modelId || ao.modelId || ''),
            isOrchestrator: Boolean(cat.activeFamily.isOrchestratorFamily),
            plannerValue: ap && ap.value !== undefined ? toJsonSafe(ap.value) : null,
            plannerLabel: ap?.label ? String(ap.label) : '',
          };
        }
      }
    }

    if (familiesOut.length === 0) {
      const { modelOptions, customModels } = readReduxModelOptions(st);
      const merged = modelOptions.concat(customModels).filter((o) => !o.disabled);
      const famMap = new Map();
      for (const opt of merged) {
        const parsed = parseEffortSuffix(opt.label);
        const base = parsed.baseName || opt.label;
        if (!famMap.has(base)) {
          famMap.set(base, {
            baseName: base,
            group: /orchestrator|编排器/i.test(base) ? 'orch' : 'primary',
            isOrchestrator: /orchestrator|编排器/i.test(base),
            variants: [],
          });
        }
        famMap.get(base).variants.push({
          effort: parsed.effort,
          displayEffort: formatDisplayEffort(parsed.effort),
          label: opt.label,
          value: toJsonSafe(opt.value),
          customLabel: opt.customLabel || '',
          plannerValue: null,
          modelId: opt.modelId || '',
        });
      }
      for (const fam of famMap.values()) familiesOut.push(fam);
    }

    let selected = null;
    const convModelVal = convPick && typeof convPick === 'object' ? convPick.model : convPick;
    const convCustomLbl = convPick && typeof convPick === 'object' ? String(convPick.customLabel || '') : '';
    const convOrchVal = convOrch && typeof convOrch === 'object' ? convOrch.model : convOrch;

    if (convModelVal !== undefined && convModelVal !== null) {
      for (const fam of familiesOut) {
        for (const v of fam.variants) {
          const valMatch = v.value === convModelVal || String(v.value) === String(convModelVal);
          const customOk = !convCustomLbl || v.customLabel === convCustomLbl || v.label === convCustomLbl;
          const plannerOk =
            !fam.isOrchestrator ||
            convOrchVal === undefined ||
            convOrchVal === null ||
            convOrchVal === 0 ||
            v.plannerValue === convOrchVal ||
            String(v.plannerValue) === String(convOrchVal);
          if (valMatch && customOk && plannerOk) {
            selected = {
              label: v.label,
              baseName: fam.baseName,
              effort: v.effort,
              displayEffort: v.displayEffort,
              value: v.value,
              customLabel: v.customLabel,
              modelId: v.modelId,
              isOrchestrator: fam.isOrchestrator,
              plannerValue: v.plannerValue,
              plannerLabel: fam.isOrchestrator ? v.label : '',
            };
            break;
          }
        }
        if (selected) break;
      }
    }

    if (!selected) {
      if (fallbackSelected) {
        selected = fallbackSelected;
      } else if (familiesOut.length > 0 && familiesOut[0].variants.length > 0) {
        const f0 = familiesOut[0];
        const v0 = f0.variants[0];
        selected = {
          label: v0.label,
          baseName: f0.baseName,
          effort: v0.effort,
          displayEffort: v0.displayEffort,
          value: v0.value,
          customLabel: v0.customLabel,
          modelId: v0.modelId,
          isOrchestrator: f0.isOrchestrator,
          plannerValue: v0.plannerValue,
          plannerLabel: f0.isOrchestrator ? v0.label : '',
        };
      }
    }

    return {
      ok: true,
      cascadeId: cid || '',
      selected,
      families: familiesOut,
    };
  }

  function listModels(payload = {}) {
    const rawCid = typeof payload?.cascadeId === 'string' ? payload.cascadeId.trim() : '';
    if (rawCid && !uuidRe.test(rawCid)) {
      return { ok: false, error: 'invalid_cascade_id' };
    }
    let { store } = locateHandles();
    if (!store) ({ store } = locateHandles(true));
    if (!store) return { ok: false, error: 'store_unavailable' };
    const catalog = normalizeModelCatalog(store, rawCid);
    return {
      ...catalog,
      slashCommands: sanitizeSlashCommands(discoverSlashCommandItems()),
    };
  }

  function selectModel(payload = {}) {
    const rawCid = typeof payload?.cascadeId === 'string' ? payload.cascadeId.trim() : '';
    if (rawCid && !uuidRe.test(rawCid)) {
      return { ok: false, error: 'invalid_cascade_id' };
    }
    const targetModel = payload?.model;
    const validTarget =
      (typeof targetModel === 'number' && Number.isFinite(targetModel)) ||
      (typeof targetModel === 'string' && targetModel.trim().length > 0 && targetModel.trim().length <= 128);
    if (!validTarget) return { ok: false, error: 'invalid_model' };

    const customLabel = typeof payload?.customLabel === 'string' ? payload.customLabel.trim().slice(0, 128) : '';
    const hasPlanner =
      payload?.plannerModel !== undefined && payload?.plannerModel !== null && payload?.plannerModel !== '';
    const plannerTarget = payload?.plannerModel;
    if (hasPlanner) {
      const validPlanner =
        (typeof plannerTarget === 'number' && Number.isFinite(plannerTarget)) ||
        (typeof plannerTarget === 'string' && plannerTarget.trim().length > 0 && plannerTarget.trim().length <= 128);
      if (!validPlanner) return { ok: false, error: 'invalid_planner_model' };
    }

    let { store } = locateHandles();
    if (!store) ({ store } = locateHandles(true));
    if (!store || typeof store.dispatch !== 'function') return { ok: false, error: 'store_unavailable' };

    const st = safeCall(() => store.getState()) || {};
    const api = safeCall(() => modelApi?.discoverModelSelectorApi?.()) || null;
    const reduxOpts = readReduxModelOptions(st);
    const allOpts = []
      .concat(Array.isArray(api?.modelOptions) ? api.modelOptions : reduxOpts.modelOptions)
      .concat(Array.isArray(api?.customModels) ? api.customModels : reduxOpts.customModels)
      .filter((o) => o && !o.disabled);

    const findMatch = (val, prefCustom) => {
      if (prefCustom) {
        const byCustom = allOpts.find(
          (o) =>
            (o.value === val || String(o.value) === String(val) || o.modelId === val) &&
            (o.customLabel === prefCustom || o.label === prefCustom)
        );
        if (byCustom) return byCustom;
      }
      return allOpts.find((o) => o.value === val || String(o.value) === String(val) || o.modelId === val) || null;
    };

    const matched = findMatch(targetModel, customLabel);
    if (!matched) return { ok: false, error: 'model_not_found' };

    let matchedPlanner = null;
    if (hasPlanner) {
      const plannerPool = Array.isArray(api?.orchestratorPlanners)
        ? api.orchestratorPlanners.filter((o) => o && !o.disabled)
        : allOpts;
      matchedPlanner =
        plannerPool.find(
          (o) => o.value === plannerTarget || String(o.value) === String(plannerTarget) || o.modelId === plannerTarget
        ) || null;
      if (!matchedPlanner) return { ok: false, error: 'model_not_found' };
    }

    const selCid =
      typeof document !== 'undefined'
        ? document.querySelector('[data-testid="conversation-row-sidebar"][data-selected="true"]')?.getAttribute('data-cascade-id')
        : '';
    const isActivePane =
      !rawCid ||
      (typeof window !== 'undefined' &&
        ((typeof window.location?.pathname === 'string' && window.location.pathname.includes(rawCid)) ||
          window.__ag_watched_cascade_id === rawCid ||
          selCid === rawCid));

    let appliedViaNative = false;
    if (isActivePane && api && typeof modelApi?.applyModelSelectionOption === 'function') {
      try {
        modelApi.applyModelSelectionOption(api, matched, matchedPlanner);
        appliedViaNative = true;
      } catch {}
    }

    if (!appliedViaNative || api?.isReduxFallback || rawCid) {
      if (matchedPlanner) {
        store.dispatch({
          type: 'modelSelection/orchestratorModelPicked',
          payload: {
            ...(rawCid ? { cascadeId: rawCid, conversationId: rawCid } : {}),
            model: matchedPlanner.value,
          },
        });
      }
      store.dispatch({
        type: 'modelSelection/modelPicked',
        payload: {
          ...(rawCid ? { cascadeId: rawCid, conversationId: rawCid } : {}),
          model: matched.value,
          ...(matched.customLabel || customLabel ? { customLabel: matched.customLabel || customLabel } : {}),
        },
      });
    }

    const catalog = normalizeModelCatalog(store, rawCid);
    return {
      ok: true,
      cascadeId: rawCid || '',
      selected: catalog.selected,
      catalog,
    };
  }

  return { normalizeModelCatalog, listModels, selectModel };
}
