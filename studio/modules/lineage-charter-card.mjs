/**
 * Pure-DOM Live Lineage Charter Card & Handoff Preview (`studio/modules/lineage-charter-card.mjs`):
 * - Renders the expandable 5-section interactive Lineage Charter drawer inside `#agy-handoff-lineage-bar`
 *   (Hop breadcrumb, Hop-0 Goal editor, Execution Path / Milestones, Guardrails, Tombstones, Artifacts).
 * - Preserves inline `<input>` focus across background syncs via persistent input-row containers.
 * - Zero unsafe HTML sinks, zero `.append(&&)`, zero MutationObserver, all nodes `markOwn`.
 */
import { markOwn, setAttr, setLeafText } from '../core/dom.mjs';

function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  markOwn(el);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

const MS_STATUS_GLYPH = { done: '✓', active: '▶', pending: '○' };

function createInlineAddRow({ placeholder, btnLabel, onSubmit }) {
  const row = makeEl('div', 'agy-hlb-inline-add');
  const inp = document.createElement('input');
  markOwn(inp);
  inp.type = 'text';
  inp.className = 'agy-hlb-add-input';
  inp.maxLength = 200;
  inp.placeholder = placeholder;

  const btn = makeEl('button', 'agy-hlb-add-btn', btnLabel);
  btn.type = 'button';

  const commit = async () => {
    const val = String(inp.value || '').trim();
    if (!val || inp.disabled) return;
    inp.disabled = true;
    btn.disabled = true;
    try {
      const ok = await onSubmit(val);
      if (ok !== false) inp.value = '';
    } finally {
      inp.disabled = false;
      btn.disabled = false;
    }
  };

  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    void commit();
  });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      void commit();
    }
  });
  row.append(inp, btn);
  return { row, inp, btn };
}

export function createLineageCharterCardView({ onOpenHop, onMutate } = {}) {
  const drawerEl = makeEl('div', 'agy-hlb-drawer');
  drawerEl.hidden = true;

  const loadingEl = makeEl('div', 'agy-hlb-loading', '');
  loadingEl.hidden = true;
  drawerEl.appendChild(loadingEl);

  // 1. Lineage Hop Breadcrumb + Worktree + Distill controls
  const secHops = makeEl('div', 'agy-hlb-sec agy-hlb-sec-hops');
  const hopsHdr = makeEl('div', 'agy-hlb-sec-hdr');
  const hopsLbl = makeEl('span', 'agy-hlb-sec-title', '');
  const hopsHdrRight = makeEl('div', 'agy-hlb-hdr-right');
  const distillPill = makeEl('span', 'agy-hlb-distill-pill', '');
  distillPill.hidden = true;
  const redistillBtn = makeEl('button', 'agy-hlb-redistill-btn', '');
  redistillBtn.type = 'button';
  const wtBadge = makeEl('span', 'agy-hlb-wt-pill', '');
  wtBadge.hidden = true;
  hopsHdrRight.append(distillPill, redistillBtn, wtBadge);
  hopsHdr.append(hopsLbl, hopsHdrRight);
  const hopsTrail = makeEl('div', 'agy-hlb-hops-trail');
  secHops.append(hopsHdr, hopsTrail);

  // 2. Hop-0 Root Goal (inline edit) & Live Current State
  const secGoal = makeEl('div', 'agy-hlb-sec agy-hlb-sec-goal');
  const goalHdr = makeEl('div', 'agy-hlb-sec-hdr');
  const goalLbl = makeEl('span', 'agy-hlb-sec-title', '');
  const goalEditBtn = makeEl('button', 'agy-hlb-mini-btn', '');
  goalEditBtn.type = 'button';
  goalHdr.append(goalLbl, goalEditBtn);
  const goalTextEl = makeEl('div', 'agy-hlb-goal-text', '');
  const goalEditWrap = makeEl('div', 'agy-hlb-goal-edit');
  goalEditWrap.hidden = true;
  const goalInp = document.createElement('input');
  markOwn(goalInp);
  goalInp.type = 'text';
  goalInp.className = 'agy-hlb-add-input';
  goalInp.maxLength = 320;
  const goalSaveBtn = makeEl('button', 'agy-hlb-add-btn', '');
  goalSaveBtn.type = 'button';
  const goalCancelBtn = makeEl('button', 'agy-hlb-mini-btn', '');
  goalCancelBtn.type = 'button';
  goalEditWrap.append(goalInp, goalSaveBtn, goalCancelBtn);
  const targetsEl = makeEl('div', 'agy-hlb-targets');
  targetsEl.hidden = true;
  const stateLineEl = makeEl('div', 'agy-hlb-state-line', '');
  stateLineEl.hidden = true;
  secGoal.append(goalHdr, goalTextEl, goalEditWrap, targetsEl, stateLineEl);

  // 3. Execution Path / Milestones
  const secMs = makeEl('div', 'agy-hlb-sec agy-hlb-sec-ms');
  const msHdr = makeEl('div', 'agy-hlb-sec-hdr');
  const msLbl = makeEl('span', 'agy-hlb-sec-title', '');
  msHdr.appendChild(msLbl);
  const msList = makeEl('div', 'agy-hlb-list');
  const msAdd = createInlineAddRow({
    placeholder: '',
    btnLabel: '+',
    onSubmit: (text) => onMutate?.({ op: 'addMilestone', text }),
  });
  secMs.append(msHdr, msList, msAdd.row);

  // 4. Two-column Grid: Guardrails & Tombstones
  const secRules = makeEl('div', 'agy-hlb-grid');

  const colGrd = makeEl('div', 'agy-hlb-sec');
  const grdHdr = makeEl('div', 'agy-hlb-sec-hdr');
  const grdLbl = makeEl('span', 'agy-hlb-sec-title', '');
  grdHdr.appendChild(grdLbl);
  const grdList = makeEl('div', 'agy-hlb-list');
  const grdAdd = createInlineAddRow({
    placeholder: '',
    btnLabel: '+',
    onSubmit: (text) => onMutate?.({ op: 'addGuardrail', text }),
  });
  colGrd.append(grdHdr, grdList, grdAdd.row);

  const colTomb = makeEl('div', 'agy-hlb-sec');
  const tombHdr = makeEl('div', 'agy-hlb-sec-hdr');
  const tombLbl = makeEl('span', 'agy-hlb-sec-title', '');
  tombHdr.appendChild(tombLbl);
  const tombList = makeEl('div', 'agy-hlb-list');
  const tombAdd = createInlineAddRow({
    placeholder: '',
    btnLabel: '+',
    onSubmit: (text) => onMutate?.({ op: 'addTombstone', text }),
  });
  colTomb.append(tombHdr, tombList, tombAdd.row);

  secRules.append(colGrd, colTomb);

  // 5. Artifacts & Sync Footer
  const secFoot = makeEl('div', 'agy-hlb-foot');
  const artWrap = makeEl('div', 'agy-hlb-art-wrap');
  const syncPill = makeEl('span', 'agy-hlb-sync-pill', '');
  syncPill.hidden = true;
  secFoot.append(artWrap, syncPill);

  drawerEl.append(secHops, secGoal, secMs, secRules, secFoot);

  let activeCid = '';
  let currentView = null;
  let goalEditing = false;
  let redistillBusy = false;
  let lastRenderSig = '';

  redistillBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (redistillBusy) return;
    redistillBusy = true;
    redistillBtn.disabled = true;
    setLeafText(redistillBtn, redistillBtn.getAttribute('data-busy-lbl') || '…');
    void Promise.resolve(onMutate?.({ op: 'redistill' })).finally(() => {
      redistillBusy = false;
      redistillBtn.disabled = false;
      setLeafText(redistillBtn, redistillBtn.getAttribute('data-idle-lbl') || '↺');
    });
  });

  function syncGoalEditVisibility() {
    goalTextEl.hidden = goalEditing;
    goalEditWrap.hidden = !goalEditing;
    goalEditBtn.hidden = goalEditing;
  }

  async function commitGoalEdit() {
    if (!goalEditing) return;
    const text = String(goalInp.value || '').trim();
    goalSaveBtn.disabled = true;
    try {
      const ok = await onMutate?.({ op: 'setGoal', text });
      if (ok !== false) {
        goalEditing = false;
        syncGoalEditVisibility();
      }
    } finally {
      goalSaveBtn.disabled = false;
    }
  }

  goalEditBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    goalEditing = true;
    goalInp.value = currentView?.effectiveGoal || currentView?.rootGoal || '';
    syncGoalEditVisibility();
    goalInp.focus();
  });
  goalCancelBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    goalEditing = false;
    syncGoalEditVisibility();
  });
  goalSaveBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    void commitGoalEdit();
  });
  goalInp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      void commitGoalEdit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      goalEditing = false;
      syncGoalEditVisibility();
    }
  });

  function render({ cid, expanded, loading, view, isZh, saveNotice = '' }) {
    const tr = (zh, en) => (isZh ? zh : en);
    if (cid !== activeCid) {
      activeCid = cid || '';
      goalEditing = false;
      msAdd.inp.value = '';
      grdAdd.inp.value = '';
      tombAdd.inp.value = '';
      lastRenderSig = '';
      syncGoalEditVisibility();
    }
    currentView = view || null;
    drawerEl.hidden = !expanded;
    if (!expanded) return;

    const showLoading = Boolean(loading && !view);
    loadingEl.hidden = !showLoading;
    if (showLoading) {
      setLeafText(loadingEl, tr('正在加载谱系宪章…', 'Loading Lineage Charter…'));
    }

    const bodyHidden = showLoading || !view;
    secHops.hidden = bodyHidden;
    secGoal.hidden = bodyHidden;
    secMs.hidden = bodyHidden;
    secRules.hidden = bodyHidden;
    secFoot.hidden = bodyHidden;
    if (bodyHidden) return;

    // Labels & placeholders
    setLeafText(hopsLbl, tr('谱系路径', 'Lineage Path'));
    setLeafText(goalLbl, tr('Hop-0 根目标', 'Hop-0 Root Goal'));
    setLeafText(goalEditBtn, tr('编辑', 'Edit'));
    setLeafText(goalSaveBtn, tr('保存', 'Save'));
    setLeafText(goalCancelBtn, tr('取消', 'Cancel'));
    setLeafText(msLbl, tr('推进顺序 / 里程碑', 'Execution Path / Milestones'));
    setLeafText(grdLbl, tr('生效铁律', 'Guardrails'));
    setLeafText(tombLbl, tr('已证伪死路', 'Dead-Ends'));
    msAdd.inp.placeholder = tr('+ 添加推进步骤 (回车提交)', '+ Add milestone (Enter)');
    grdAdd.inp.placeholder = tr('+ 添加铁律 (下轮生效)', '+ Add guardrail');
    tombAdd.inp.placeholder = tr('+ 记录死路 / 避坑', '+ Add dead-end');

    const rev = Number(view.revision || 0);
    if (saveNotice) {
      syncPill.hidden = false;
      setLeafText(syncPill, saveNotice);
    } else if (rev > 0) {
      syncPill.hidden = false;
      setLeafText(syncPill, tr(`已修订 rev ${rev} · 下轮同步模型`, `rev ${rev} · Synced on next turn`));
    } else {
      syncPill.hidden = true;
    }

    const dStatus = view.distillStatus || 'fallback';
    const dAt = Number(view.distilledAtMs || 0);
    const curState = String(view.currentState || '').trim();
    const isDistillingUi = redistillBusy || dStatus === 'distilling';
    const idleRedistillLbl = tr('重新提炼', 'Redistill');
    const busyRedistillLbl = tr('提炼中…', 'Distilling…');
    redistillBtn.setAttribute('data-idle-lbl', idleRedistillLbl);
    redistillBtn.setAttribute('data-busy-lbl', busyRedistillLbl);
    redistillBtn.disabled = isDistillingUi;
    setLeafText(redistillBtn, isDistillingUi ? busyRedistillLbl : idleRedistillLbl);
    redistillBtn.title = tr('使用 Flash 模型从跨跳 CHECKPOINT 与关键指令重新提炼轨迹', 'Re-distill trajectory from checkpoints & directives');

    distillPill.hidden = false;
    distillPill.classList.toggle('is-ready', dStatus === 'ready' && !isDistillingUi);
    distillPill.classList.toggle('is-distilling', isDistillingUi);
    distillPill.classList.toggle('is-fallback', dStatus !== 'ready' && !isDistillingUi);
    setLeafText(
      distillPill,
      isDistillingUi
        ? tr('✦ 提炼轨迹中…', '✦ Distilling…')
        : dStatus === 'ready'
          ? tr('✦ AI 提炼', '✦ Distilled')
          : dStatus === 'no_api_key'
            ? tr('基础提取 (未配 Key)', 'Basic (No Key)')
            : tr('基础提取', 'Basic')
    );

    const viewSig = JSON.stringify({
      cid,
      isZh,
      rev,
      dStatus,
      dAt,
      curState,
      goal: view.effectiveGoal || '',
      wt: view.activeWorktreeRoot || '',
      hops: (view.hopNodes || []).map((n) => `${n.hopIndex}:${n.cid}:${n.title}`),
      ms: (view.milestones || []).map((m) => `${m.id}:${m.stage || ''}:${m.status}:${m.text}`),
      ptgt: (view.pinnedTargets || []).map((t) => `${t?.id || ''}:${t?.key || ''}:${t?.text || ''}:${t?.hopIndex ?? ''}`),
      grd: (view.guardrails || []).map((g) => `${g.id}:${g.rule}`),
      tomb: (view.tombstones || []).map((t) => `${t.id}:${t.text}`),
      art: (view.chainArtifacts || []).map((a) => `${a.name}:${a.hopIndex}`),
    });
    if (viewSig === lastRenderSig) return;
    lastRenderSig = viewSig;

    // 1. Hops & Worktree
    const wtName = view.activeWorktreeRoot
      ? String(view.activeWorktreeRoot).split(/[\\/]/).filter(Boolean).pop()
      : '';
    if (wtName) {
      wtBadge.hidden = false;
      setLeafText(wtBadge, `WT: ${wtName}`);
      wtBadge.title = view.activeWorktreeRoot;
    } else {
      wtBadge.hidden = true;
    }

    const hopNodes = Array.isArray(view.hopNodes) ? view.hopNodes : [];
    hopsTrail.replaceChildren();
    hopNodes.forEach((node, idx) => {
      if (idx > 0) {
        hopsTrail.appendChild(makeEl('span', 'agy-hlb-hop-sep', '→'));
      }
      const label = node.isCurrent
        ? `H${node.hopIndex} · ${node.title} (${tr('当前', 'Now')})`
        : `H${node.hopIndex} · ${node.title}`;
      const chip = makeEl('button', `agy-hlb-hop-chip${node.isCurrent ? ' is-current' : ''}`, label);
      chip.type = 'button';
      chip.disabled = Boolean(node.isCurrent);
      if (!node.isCurrent) {
        chip.title = tr(`切换到历史窗口：${node.title}`, `Switch to hop: ${node.title}`);
        chip.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          onOpenHop?.(node.cid);
        });
      }
      hopsTrail.appendChild(chip);
    });

    // 2. Goal text & Live currentState (never overwrite while user edits goalInp)
    if (!goalEditing) {
      const gTxt = view.effectiveGoal || view.rootGoal || tr('（尚未提取到根目标，可点右侧编辑补充）', '(No root goal extracted yet — click Edit to set)');
      setLeafText(goalTextEl, gTxt);
      goalTextEl.classList.toggle('is-empty', !(view.effectiveGoal || view.rootGoal));
    }
    if (curState) {
      stateLineEl.hidden = false;
      setLeafText(stateLineEl, tr(`当前进展：${curState}`, `Current: ${curState}`));
    } else {
      stateLineEl.hidden = true;
    }

    // 2b. Pinned Quantitative Targets
    targetsEl.replaceChildren();
    const targets = Array.isArray(view.pinnedTargets) ? view.pinnedTargets.filter((t) => t && t.text) : [];
    if (targets.length > 0) {
      targetsEl.hidden = false;
      for (const t of targets) {
        const chip = makeEl('span', 'agy-hlb-target-chip');
        if (t.hopIndex !== undefined && t.hopIndex !== null) {
          chip.title = tr(`量化目标 (来自 H${Number(t.hopIndex)})`, `Pinned target (from H${Number(t.hopIndex)})`);
        }
        const txt = makeEl('span', 'agy-hlb-target-text', t.text);
        const rmBtn = makeEl('button', 'agy-hlb-target-rm', '×');
        rmBtn.type = 'button';
        rmBtn.title = tr('移除量化目标（不再自动钉住）', 'Dismiss pinned target');
        rmBtn.setAttribute('aria-label', tr(`移除目标 ${t.text}`, `Dismiss target ${t.text}`));
        rmBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (t.id) void onMutate?.({ op: 'dismiss', id: t.id });
        });
        chip.append(txt, rmBtn);
        targetsEl.appendChild(chip);
      }
    } else {
      targetsEl.hidden = true;
    }

    // 3. Milestones list
    msList.replaceChildren();
    const msItems = Array.isArray(view.milestones) ? view.milestones : [];
    if (msItems.length === 0) {
      msList.appendChild(makeEl('div', 'agy-hlb-empty', tr('暂无里程碑，可在下方添加推进步骤', 'No milestones yet — add one below')));
    } else {
      for (const m of msItems) {
        const row = makeEl('div', `agy-hlb-item agy-hlb-ms-row is-${m.status || 'pending'}`);
        const stBtn = makeEl('button', `agy-hlb-ms-status is-${m.status || 'pending'}`, MS_STATUS_GLYPH[m.status] || '○');
        stBtn.type = 'button';
        stBtn.title = tr('点击切换状态 (○ → ▶ → ✓)', 'Cycle status (○ → ▶ → ✓)');
        stBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          void onMutate?.({ op: 'toggleMilestone', id: m.id });
        });
        const stageTag = m.stage ? makeEl('span', 'agy-hlb-ms-stage', m.stage) : null;
        const txt = makeEl('span', 'agy-hlb-item-text', m.text);
        const rmBtn = makeEl('button', 'agy-hlb-item-rm', '×');
        rmBtn.type = 'button';
        rmBtn.title = tr('移除步骤', 'Remove milestone');
        rmBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          void onMutate?.({ op: 'removeMilestone', id: m.id });
        });
        if (stageTag) row.append(stBtn, stageTag, txt, rmBtn);
        else row.append(stBtn, txt, rmBtn);
        msList.appendChild(row);
      }
    }

    // 4. Guardrails & Tombstones lists
    grdList.replaceChildren();
    const grds = Array.isArray(view.guardrails) ? view.guardrails : [];
    if (grds.length === 0) {
      grdList.appendChild(makeEl('div', 'agy-hlb-empty', tr('暂无额外铁律', 'No guardrails yet')));
    } else {
      for (const g of grds) {
        const row = makeEl('div', 'agy-hlb-item');
        const dot = makeEl('span', 'agy-hlb-bullet is-guard', '!');
        const txt = makeEl('span', 'agy-hlb-item-text', g.rule);
        const rmBtn = makeEl('button', 'agy-hlb-item-rm', '×');
        rmBtn.type = 'button';
        rmBtn.title = tr('划掉此铁律（不再复活）', 'Dismiss guardrail');
        rmBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          void onMutate?.({ op: 'removeGuardrail', id: g.id });
        });
        row.append(dot, txt, rmBtn);
        grdList.appendChild(row);
      }
    }

    tombList.replaceChildren();
    const tombs = Array.isArray(view.tombstones) ? view.tombstones : [];
    if (tombs.length === 0) {
      tombList.appendChild(makeEl('div', 'agy-hlb-empty', tr('暂无死路记录', 'No dead-ends recorded')));
    } else {
      for (const t of tombs) {
        const row = makeEl('div', 'agy-hlb-item agy-hlb-tomb');
        const dot = makeEl('span', 'agy-hlb-bullet is-tomb', '✕');
        const txt = makeEl('span', 'agy-hlb-item-text', t.text);
        const rmBtn = makeEl('button', 'agy-hlb-item-rm', '×');
        rmBtn.type = 'button';
        rmBtn.title = tr('移除死路记录', 'Remove dead-end');
        rmBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          void onMutate?.({ op: 'removeTombstone', id: t.id });
        });
        row.append(dot, txt, rmBtn);
        tombList.appendChild(row);
      }
    }

    // 5. Chain Artifacts
    artWrap.replaceChildren();
    const arts = Array.isArray(view.chainArtifacts) ? view.chainArtifacts : [];
    if (arts.length > 0) {
      artWrap.appendChild(makeEl('span', 'agy-hlb-art-lbl', tr('谱系文档:', 'Artifacts:')));
      for (const a of arts.slice(0, 6)) {
        const chip = makeEl('span', 'agy-hlb-art-chip', `H${Number(a.hopIndex || 0)} · ${a.name}`);
        chip.title = a.path || a.name;
        artWrap.appendChild(chip);
      }
    }
  }

  function isEditingActiveInput() {
    if (typeof document === 'undefined') return false;
    const act = document.activeElement;
    return Boolean(act && drawerEl.contains(act) && act.matches?.('input, textarea, select'));
  }

  return {
    el: drawerEl,
    render,
    isEditingActiveInput,
  };
}

export function appendCharterPreviewToHandoffCard(cardEl, { charterSummary, isZh }) {
  if (!cardEl || !charterSummary) return;
  const tr = (zh, en) => (isZh ? zh : en);
  const box = makeEl('div', 'agy-am-charter-preview');

  const top = makeEl('div', 'agy-am-cp-top');
  const title = makeEl('span', 'agy-am-cp-title', tr('活态谱系宪章', 'Live Lineage Charter'));
  top.appendChild(title);
  const rev = Number(charterSummary.revision || 0);
  if (rev > 0) {
    top.appendChild(makeEl('span', 'agy-am-cp-rev', `rev ${rev}`));
  }
  const editBtn = makeEl('button', 'agy-am-cp-btn', tr('检视 / 编辑宪章', 'Inspect / Edit'));
  editBtn.type = 'button';
  editBtn.setAttribute('data-agy-auto-action', 'handoff-inspect-charter');
  top.appendChild(editBtn);
  box.appendChild(top);

  if (charterSummary.rootGoal) {
    const goalEl = makeEl('div', 'agy-am-cp-goal', charterSummary.rootGoal);
    goalEl.title = charterSummary.rootGoal;
    box.appendChild(goalEl);
  }

  const stats = tr(
    `路线 ${charterSummary.milestoneDone || 0}/${charterSummary.milestoneTotal || 0} · ${charterSummary.guardrailCount || 0} 铁律 · ${charterSummary.tombstoneCount || 0} 死路`,
    `Path ${charterSummary.milestoneDone || 0}/${charterSummary.milestoneTotal || 0} · ${charterSummary.guardrailCount || 0} guardrails · ${charterSummary.tombstoneCount || 0} dead-ends`
  );
  box.appendChild(makeEl('div', 'agy-am-cp-stats', stats));
  cardEl.appendChild(box);
}
