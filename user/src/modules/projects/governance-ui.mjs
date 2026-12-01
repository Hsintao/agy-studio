/**
 * Standalone Project Governance Onboarding & Self-Evolution UI Controller.
 * Renders the Cockpit Governance Card (for both Git & non-Git directories, independent of worktrees),
 * binds adopt / upgrade / relax / replay / init-git / /grill-me / dismiss / rollback actions,
 * and computes Topbar governance chip state (`#agy-conv-project-bar .ag-cpb-gov`).
 */
export function createProjectGovernanceUi(ctx) {
  const {
    L,
    rtState,
    pState,
    pHooks,
    escapeHtml,
    showProjectsFloatingNotice,
    fetchProjectWorkspaceStatus,
  } = ctx;

  function resolvePolicyBadge(dirPath, wsStatus) {
    if (!dirPath) return null;
    return pState.pdWorkflowPolicyByProj?.[dirPath] || wsStatus?.workflowPolicy || pState.projectsWorkspaceStatusMap?.[dirPath]?.workflowPolicy || null;
  }

  function isFpDismissed(dirPath, fp, badge) {
    if (!dirPath) return false;
    if (fp && pState.pdGovDismissedFpByProj?.[dirPath] === fp) return true;
    return Boolean(badge?.dismissed);
  }

  function formatArchetypeLabel(arch) {
    const map = {
      app: L('应用工程', 'App'),
      infra: L('运维基建', 'Infra'),
      exploration: L('实验探索', 'Exploration'),
      prototype: L('原型工具', 'Prototype'),
      docs: L('文档写作', 'Docs'),
      unclassified: L('待识别', 'Unclassified'),
    };
    return map[arch] || arch || map.unclassified;
  }

  function formatModeLabel(mode, plain = false) {
    if (plain) {
      if (mode === 'worktree-only') return L('隔离运行', 'Isolated');
      if (mode === 'protect-main') return L('保护主干', 'Protect main');
      return L('宽松记录', 'Flexible');
    }
    return mode || 'observe';
  }

  function buildReplaySummaryTxt(dirPath, plain) {
    const replayRes = pState.pdGovReplayByProj?.[dirPath] || null;
    if (!replayRes || !replayRes.ok) return '';
    if (replayRes.emptyHistory) {
      return ` · ${L('暂无历史操作记录', 'No prior command history')}`;
    }
    const total = Number(replayRes.summary?.toolCallsEvaluated || 0);
    const newlyBlocked = Number(replayRes.summary?.newlyFlaggedCount || 0);
    const newlyAllowed = Number(replayRes.summary?.newlyAllowedCount || 0);
    return plain
      ? ` · ${L(`参考过去 ${total} 次操作：将多提醒 ${newlyBlocked} 次，减少打扰 ${newlyAllowed} 次`, `Checked ${total} past actions: +${newlyBlocked} prompts, -${newlyAllowed} relaxed`)}`
      : ` · ${L(`回放 ${total} 次操作：新增拦截 ${newlyBlocked} 次，放行 ${newlyAllowed} 次`, `Replay ${total} calls: +${newlyBlocked} flagged, -${newlyAllowed} relaxed`)}`;
  }

  function buildCockpitGovernanceCardHtml({ project, wsStatus, hasLocalDir }) {
    if (!hasLocalDir || !project?.dirPath) return '';
    const wfPolicy = resolvePolicyBadge(project.dirPath, wsStatus);
    if (!wfPolicy || wfPolicy.localGuardrailActive) return '';

    const busy = Boolean(
      pState.pdWtBusyKey === project.dirPath ||
        pState.pdGovInitBusyByProj?.[project.dirPath] ||
        pState.pdGovRollbackBusyByProj?.[project.dirPath]
    );
    const replayBusy = Boolean(pState.pdGovReplayBusyByProj?.[project.dirPath]);
    const snapshotCount = Number(wfPolicy.snapshotMeta?.count || 0);
    const evo = wfPolicy.source === 'project' ? wfPolicy.evolution || null : null;
    const rec = wfPolicy.source === 'default' ? wfPolicy.recommendation || null : null;

    const showNonGit = wfPolicy.gitState === 'none' && Boolean(rec) && !isFpDismissed(project.dirPath, rec?.fingerprint, wfPolicy);
    const showInitGitRepo =
      wfPolicy.gitState !== 'none' &&
      wfPolicy.source === 'default' &&
      Boolean(rec) &&
      !isFpDismissed(project.dirPath, rec?.fingerprint, wfPolicy);
    const showEvo = Boolean(evo) && !isFpDismissed(project.dirPath, evo?.fingerprint, null);

    const rollbackBtnHtml =
      snapshotCount > 0
        ? `<button type="button" class="ag-pd-wt-nudge-btn ag-pd-gov-undo-btn" data-ag-pd-gov-rollback="true"${busy ? ' disabled' : ''}>${escapeHtml(L('撤销上次变更', 'Undo last change'))}</button>`
        : '';

    if (showNonGit) {
      const plain = Boolean(rec.plainLanguageMode);
      const archLbl = formatArchetypeLabel(rec.archetype);
      const modeLbl = formatModeLabel(rec.mode, plain);
      const topReason = Array.isArray(rec.reasons) && rec.reasons.length ? String(rec.reasons[0] || '') : '';
      const txt = plain
        ? L(
            `已识别为「${archLbl}」目录，建议保护方案：${modeLbl}${topReason ? `（${topReason}）` : ''}`,
            `Detected ${archLbl} folder — suggested guard: ${modeLbl}${topReason ? ` (${topReason})` : ''}`
          )
        : L(
            `未初始化 Git · 识别为 ${archLbl}，推荐初始化并应用 ${modeLbl}${topReason ? `（${topReason}）` : ''}`,
            `No Git repo · Detected ${archLbl}, recommend init + ${modeLbl}${topReason ? ` (${topReason})` : ''}`
          );
      const initBusy = Boolean(pState.pdGovInitBusyByProj?.[project.dirPath]);
      const initLbl = initBusy ? L('初始化中…', 'Initializing…') : L('初始化 Git 并应用', 'Init Git & Apply');
      return `<div class="ag-pd-section ag-pd-gov-card" data-ag-pd-gov-card="true" data-kind="nogit">
        <div class="ag-pd-sec-hdr">
          <span class="ag-pd-sec-title">${L('协作与保护', 'Governance')}</span>
          <span class="ag-pd-gov-pill" data-kind="nogit">${escapeHtml(L('未初始化 Git', 'No Git'))}</span>
        </div>
        <div class="ag-pd-wt-nudge ag-pd-gov-nudge" data-kind="nogit">
          <span class="ag-pd-wt-nudge-txt">${escapeHtml(txt)}</span>
          <div class="ag-pd-wt-nudge-acts">
            <button type="button" class="ag-pd-wt-nudge-btn is-strong" data-ag-pd-gov-init-git="true"${busy ? ' disabled' : ''}>${escapeHtml(initLbl)}</button>
            <button type="button" class="ag-pd-wt-nudge-btn" data-ag-pd-gov-customize="true"${busy ? ' disabled' : ''}>${escapeHtml(L('对话定制', 'Customize'))}</button>
            <button type="button" class="ag-pd-wt-nudge-close" data-ag-pd-gov-dismiss="true" aria-label="${escapeHtml(L('忽略提示', 'Dismiss'))}">×</button>
          </div>
        </div>
      </div>`;
    }

    if (showInitGitRepo) {
      const plain = Boolean(rec.plainLanguageMode);
      const archLbl = formatArchetypeLabel(rec.archetype);
      const modeLbl = formatModeLabel(rec.mode, plain);
      const topReason = Array.isArray(rec.reasons) && rec.reasons.length ? String(rec.reasons[0] || '') : '';
      const baseTxt = plain
        ? L(
            `推荐护栏方案：${archLbl} · ${modeLbl}${topReason ? `（${topReason}）` : ''}`,
            `Suggested guard: ${archLbl} · ${modeLbl}${topReason ? ` (${topReason})` : ''}`
          )
        : L(
            `治理未配置 · 推荐 ${archLbl} (${modeLbl})${topReason ? `（${topReason}）` : ''}`,
            `Unconfigured · Suggest ${archLbl} (${modeLbl})${topReason ? ` (${topReason})` : ''}`
          );
      const replayTxt = buildReplaySummaryTxt(project.dirPath, plain);
      const replayBtnLbl = replayBusy
        ? L('分析中…', 'Analyzing…')
        : plain
          ? L('看看会有什么不同', 'See difference')
          : L('回放检验', 'Replay check');
      return `<div class="ag-pd-section ag-pd-gov-card" data-ag-pd-gov-card="true" data-kind="init">
        <div class="ag-pd-sec-hdr">
          <span class="ag-pd-sec-title">${L('协作与保护', 'Governance')}</span>
          <span class="ag-pd-gov-pill" data-kind="init">${escapeHtml(L('待配置', 'Unconfigured'))}</span>
        </div>
        <div class="ag-pd-wt-nudge ag-pd-gov-nudge" data-kind="init">
          <span class="ag-pd-wt-nudge-txt">${escapeHtml(`${baseTxt}${replayTxt}`)}</span>
          <div class="ag-pd-wt-nudge-acts">
            <button type="button" class="ag-pd-wt-nudge-btn is-strong" data-ag-pd-gov-accept="true"${busy ? ' disabled' : ''}>${escapeHtml(L('采纳推荐', 'Adopt'))}</button>
            <button type="button" class="ag-pd-wt-nudge-btn" data-ag-pd-gov-replay="true"${busy || replayBusy ? ' disabled' : ''}>${escapeHtml(replayBtnLbl)}</button>
            <button type="button" class="ag-pd-wt-nudge-btn" data-ag-pd-gov-customize="true"${busy ? ' disabled' : ''}>${escapeHtml(L('对话定制', 'Customize'))}</button>
            ${rollbackBtnHtml}
            <button type="button" class="ag-pd-wt-nudge-close" data-ag-pd-gov-dismiss="true" aria-label="${escapeHtml(L('忽略提示', 'Dismiss'))}">×</button>
          </div>
        </div>
      </div>`;
    }

    if (showEvo) {
      const isUp = evo.direction === 'up';
      const plain = Boolean(evo.plainLanguageMode);
      const fromLbl = formatModeLabel(evo.currentMode, plain);
      const toLbl = formatModeLabel(evo.suggestedMode, plain);
      const topReason = Array.isArray(evo.reasons) && evo.reasons.length ? String(evo.reasons[0] || '') : '';
      const baseTxt = isUp
        ? L(
            `项目结构变化：建议从 ${fromLbl} 升级至 ${toLbl}${topReason ? `（${topReason}）` : ''}`,
            `Structure grew: upgrade ${fromLbl} -> ${toLbl}${topReason ? ` (${topReason})` : ''}`
          )
        : L(
            `规则摩擦较多：建议从 ${fromLbl} 放宽至 ${toLbl}${topReason ? `（${topReason}）` : ''}`,
            `Frequent blocks: relax ${fromLbl} -> ${toLbl}${topReason ? ` (${topReason})` : ''}`
          );
      const replayTxt = buildReplaySummaryTxt(project.dirPath, plain);
      const acceptLbl = isUp ? L('采纳升级', 'Apply upgrade') : L('采纳放宽', 'Apply relax');
      const replayBtnLbl = replayBusy
        ? L('分析中…', 'Analyzing…')
        : plain
          ? L('看看会有什么不同', 'See difference')
          : L('回放检验', 'Replay check');
      return `<div class="ag-pd-section ag-pd-gov-card" data-ag-pd-gov-card="true" data-kind="${isUp ? 'up' : 'down'}">
        <div class="ag-pd-sec-hdr">
          <span class="ag-pd-sec-title">${L('协作与保护', 'Governance')}</span>
          <span class="ag-pd-gov-pill" data-kind="${isUp ? 'up' : 'down'}">${escapeHtml(isUp ? L('建议升级', 'Upgrade') : L('建议放宽', 'Relax'))}</span>
        </div>
        <div class="ag-pd-wt-nudge ag-pd-gov-nudge" data-kind="${isUp ? 'up' : 'down'}">
          <span class="ag-pd-wt-nudge-txt">${escapeHtml(`${baseTxt}${replayTxt}`)}</span>
          <div class="ag-pd-wt-nudge-acts">
            <button type="button" class="ag-pd-wt-nudge-btn is-strong" data-ag-pd-gov-accept-evo="true"${busy ? ' disabled' : ''}>${escapeHtml(acceptLbl)}</button>
            <button type="button" class="ag-pd-wt-nudge-btn" data-ag-pd-gov-replay="true"${busy || replayBusy ? ' disabled' : ''}>${escapeHtml(replayBtnLbl)}</button>
            ${rollbackBtnHtml}
            <button type="button" class="ag-pd-wt-nudge-btn" data-ag-pd-gov-dismiss="true"${busy ? ' disabled' : ''}>${escapeHtml(L('忽略此变化', 'Ignore'))}</button>
          </div>
        </div>
      </div>`;
    }

    if (snapshotCount > 0) {
      const archLbl = formatArchetypeLabel(wfPolicy.archetype);
      const modeLbl = formatModeLabel(wfPolicy.mode, false);
      return `<div class="ag-pd-section ag-pd-gov-card is-compact" data-ag-pd-gov-card="true" data-kind="undo">
        <div class="ag-pd-gov-undo-row">
          <span class="ag-pd-gov-undo-meta">${escapeHtml(L(`已应用：${archLbl} · ${modeLbl}`, `Active: ${archLbl} · ${modeLbl}`))}</span>
          ${rollbackBtnHtml}
        </div>
      </div>`;
    }

    return '';
  }

  function triggerRollback(dirPath, onRefreshStatus) {
    if (!dirPath || pState.pdGovRollbackBusyByProj?.[dirPath] || typeof window.__agProjectCall !== 'function') return;
    pState.pdGovRollbackBusyByProj[dirPath] = true;
    pHooks.renderProjectsView?.();
    Promise.resolve(window.__agProjectCall('rollbackProjectGovernance', { dirPath }, 6000))
      .then((res) => {
        pState.pdGovRollbackBusyByProj[dirPath] = false;
        if (rtState.disposed) return;
        if (!res || !res.ok) {
          showProjectsFloatingNotice(res?.error || L('撤销治理变更失败', 'Rollback failed'));
          pHooks.renderProjectsView?.();
          return;
        }
        if (res.workflowPolicy) {
          pState.pdWorkflowPolicyByProj[dirPath] = res.workflowPolicy;
        }
        delete pState.pdGovReplayByProj[dirPath];
        delete pState.pdGovDismissedFpByProj[dirPath];
        const restoredLbl = res.restoredEntry?.mode || L('默认观察', 'default observe');
        showProjectsFloatingNotice(L(`已撤销并恢复为 ${restoredLbl}`, `Rolled back to ${restoredLbl}`));
        onRefreshStatus?.('', true);
        pHooks.syncConvProjectTopbar?.();
        pHooks.renderProjectsView?.();
      })
      .catch(() => {
        pState.pdGovRollbackBusyByProj[dirPath] = false;
        pHooks.renderProjectsView?.();
      });
  }

  function bindCockpitGovernanceEvents({ el, project, onRefreshStatus, startNewChatInProject }) {
    if (!el || !project?.dirPath) return;
    const dirPath = project.dirPath;

    const applyPolicyPayload = (payload, noticeMsg) => {
      if (pState.pdWtBusyKey || typeof window.__agProjectCall !== 'function') return;
      pState.pdWtBusyKey = dirPath;
      pHooks.renderProjectsView?.();
      Promise.resolve(window.__agProjectCall('setGitWorkflowPolicy', payload, 6000))
        .then((res) => {
          pState.pdWtBusyKey = '';
          if (rtState.disposed) return;
          if (!res || !res.ok) {
            showProjectsFloatingNotice(res?.error || L('应用策略失败', 'Failed to apply governance policy'));
            pHooks.renderProjectsView?.();
            return;
          }
          const prevSnapCount = Number(pState.pdWorkflowPolicyByProj?.[dirPath]?.snapshotMeta?.count || 0);
          pState.pdWorkflowPolicyByProj[dirPath] = {
            gitState: 'ready',
            mode: payload.mode,
            source: 'project',
            localGuardrailActive: false,
            archetype: payload.archetype,
            traits: payload.traits,
            gates: payload.gates,
            evolution: null,
            snapshotMeta: res.snapshotMeta || { count: Math.min(10, prevSnapCount + 1), latestTs: Date.now(), latestReason: payload.overrideReason || '' },
          };
          delete pState.pdGovReplayByProj[dirPath];
          delete pState.govOnboardingByProj[dirPath];
          showProjectsFloatingNotice(noticeMsg, {
            actionLabel: L('撤销', 'Undo'),
            onAction: () => triggerRollback(dirPath, onRefreshStatus),
          });
          onRefreshStatus?.('', true);
          pHooks.syncConvProjectTopbar?.();
          pHooks.renderProjectsView?.();
        })
        .catch(() => {
          pState.pdWtBusyKey = '';
          pHooks.renderProjectsView?.();
        });
    };

    el.querySelectorAll('[data-ag-pd-gov-init-git]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const wf = resolvePolicyBadge(dirPath);
        const rec = wf?.recommendation;
        if (!rec || pState.pdGovInitBusyByProj?.[dirPath] || typeof window.__agProjectCall !== 'function') return;
        pState.pdGovInitBusyByProj[dirPath] = true;
        pHooks.renderProjectsView?.();
        Promise.resolve(
          window.__agProjectCall(
            'initProjectGit',
            {
              dirPath,
              mode: rec.mode,
              archetype: rec.archetype,
              traits: rec.traits,
              gates: rec.gates,
              ...(Array.isArray(rec.suggestedLocalOnlyPaths) && rec.suggestedLocalOnlyPaths.length > 0
                ? { localOnlyPaths: rec.suggestedLocalOnlyPaths }
                : {}),
              overrideReason: 'initProjectGit from cockpit',
            },
            10000
          )
        )
          .then((res) => {
            pState.pdGovInitBusyByProj[dirPath] = false;
            if (rtState.disposed) return;
            if (!res || !res.ok) {
              showProjectsFloatingNotice(res?.error || L('初始化 Git 失败', 'Failed to initialize Git'));
              pHooks.renderProjectsView?.();
              return;
            }
            if (res.workflowPolicy) {
              pState.pdWorkflowPolicyByProj[dirPath] = res.workflowPolicy;
            }
            delete pState.pdGovReplayByProj[dirPath];
            delete pState.govOnboardingByProj[dirPath];
            const msg = res.downgradedFromWorktree
              ? L(
                  '已初始化 Git 并启用 protect-main（缺少 Git 提交身份，已自动降级以保障可用性）',
                  'Initialized Git with protect-main (downgraded from worktree-only: missing Git commit identity)'
                )
              : L(`已初始化 Git 并启用 ${res.appliedMode}`, `Initialized Git with ${res.appliedMode}`);
            showProjectsFloatingNotice(msg, {
              actionLabel: L('撤销', 'Undo'),
              onAction: () => triggerRollback(dirPath, onRefreshStatus),
            });
            onRefreshStatus?.('', true);
            pHooks.syncConvProjectTopbar?.();
            pHooks.renderProjectsView?.();
          })
          .catch(() => {
            pState.pdGovInitBusyByProj[dirPath] = false;
            pHooks.renderProjectsView?.();
          });
      });
    });

    el.querySelectorAll('[data-ag-pd-gov-accept]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const wf = resolvePolicyBadge(dirPath);
        const rec = wf?.recommendation;
        if (!rec) return;
        applyPolicyPayload(
          {
            dirPath,
            mode: rec.mode,
            archetype: rec.archetype,
            traits: rec.traits,
            gates: rec.gates,
            ...(Array.isArray(rec.suggestedLocalOnlyPaths) && rec.suggestedLocalOnlyPaths.length > 0
              ? { localOnlyPaths: rec.suggestedLocalOnlyPaths }
              : {}),
            overrideReason: 'adopt governance recommendation',
          },
          L(`已启用 ${rec.mode}`, `Applied ${rec.mode}`)
        );
      });
    });

    el.querySelectorAll('[data-ag-pd-gov-accept-evo]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const wf = resolvePolicyBadge(dirPath);
        const evo = wf?.evolution;
        if (!evo) return;
        applyPolicyPayload(
          {
            dirPath,
            mode: evo.suggestedMode,
            archetype: evo.suggestedArchetype,
            traits: evo.suggestedTraits,
            gates: evo.suggestedGates,
            ...(Array.isArray(evo.suggestedLocalOnlyPaths) && evo.suggestedLocalOnlyPaths.length > 0
              ? { localOnlyPaths: evo.suggestedLocalOnlyPaths }
              : {}),
            overrideReason: `evolution:${evo.direction}:${evo.suggestedMode}`,
          },
          evo.direction === 'up'
            ? L(`已升级策略为 ${evo.suggestedMode}`, `Upgraded guard to ${evo.suggestedMode}`)
            : L(`已放宽策略为 ${evo.suggestedMode}`, `Relaxed guard to ${evo.suggestedMode}`)
        );
      });
    });

    el.querySelectorAll('[data-ag-pd-gov-customize]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const prompt = L(
          `请加载 project-governance skill，结合 /grill-me 方式帮我定制本项目（${project.name}）的协作与保护规则：先探测目录结构与周边特征，再向我确认关键偏好。`,
          `Please load the project-governance skill and use a quick /grill-me flow to customize governance and collaboration rules for this project (${project.name}). Probe the folder structure first, then ask concise preference questions.`
        );
        (startNewChatInProject || pHooks.startNewChatInProject)?.(project, prompt);
      });
    });

    el.querySelectorAll('[data-ag-pd-gov-replay]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const wf = resolvePolicyBadge(dirPath);
        const cand = wf?.evolution || wf?.recommendation;
        if (!cand || pState.pdGovReplayBusyByProj?.[dirPath] || typeof window.__agProjectCall !== 'function') return;
        const isEvo = Boolean(wf?.evolution);
        pState.pdGovReplayBusyByProj[dirPath] = true;
        pHooks.renderProjectsView?.();
        Promise.resolve(
          window.__agProjectCall(
            'replayProjectGovernance',
            {
              dirPath,
              candidateMode: isEvo ? cand.suggestedMode : cand.mode,
              candidateArchetype: isEvo ? cand.suggestedArchetype : cand.archetype,
              candidateTraits: isEvo ? cand.suggestedTraits : cand.traits,
              candidateGates: isEvo ? cand.suggestedGates : cand.gates,
              candidateLocalOnlyPaths: cand.suggestedLocalOnlyPaths,
            },
            12000
          )
        )
          .then((res) => {
            pState.pdGovReplayBusyByProj[dirPath] = false;
            if (rtState.disposed) return;
            if (!res || !res.ok || !res.replay) {
              showProjectsFloatingNotice(res?.error || L('回放分析失败', 'Replay check failed'));
              pHooks.renderProjectsView?.();
              return;
            }
            pState.pdGovReplayByProj[dirPath] = res.replay;
            pHooks.renderProjectsView?.();
          })
          .catch(() => {
            pState.pdGovReplayBusyByProj[dirPath] = false;
            pHooks.renderProjectsView?.();
          });
      });
    });

    el.querySelectorAll('[data-ag-pd-gov-dismiss]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const wf = resolvePolicyBadge(dirPath);
        const evo = wf?.source === 'project' ? wf?.evolution : null;
        const rec = wf?.source === 'default' ? wf?.recommendation : null;
        const fp = evo?.fingerprint || rec?.fingerprint || `manual:${wf?.mode || 'observe'}`;
        const direction = evo ? evo.direction : 'init';
        const reason = evo?.reasons?.[0] || rec?.reasons?.[0] || '';
        pState.pdGovDismissedFpByProj[dirPath] = fp;
        if (wf && pState.pdWorkflowPolicyByProj?.[dirPath]) {
          pState.pdWorkflowPolicyByProj[dirPath] = {
            ...pState.pdWorkflowPolicyByProj[dirPath],
            ...(evo ? { evolution: null } : { dismissed: true }),
          };
        }
        pHooks.syncConvProjectTopbar?.();
        pHooks.renderProjectsView?.();
        if (typeof window.__agProjectCall === 'function') {
          Promise.resolve(
            window.__agProjectCall('dismissGovernanceEvolution', { dirPath, fingerprint: fp, direction, reason }, 5000)
          ).catch(() => {});
        }
      });
    });

    el.querySelectorAll('[data-ag-pd-gov-rollback]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        triggerRollback(dirPath, onRefreshStatus);
      });
    });
  }

  function getTopbarGovernanceChipState(project) {
    if (!project?.dirPath) return { show: false, sig: '0' };
    const wfPolicy = resolvePolicyBadge(project.dirPath);
    if (!wfPolicy || wfPolicy.localGuardrailActive) return { show: false, sig: '0' };

    const evo = wfPolicy.source === 'project' ? wfPolicy.evolution || null : null;
    if (evo && !isFpDismissed(project.dirPath, evo.fingerprint, null)) {
      const isUp = evo.direction === 'up';
      const label = isUp
        ? L(`治理: 建议升级 · 查看`, `Guard: Upgrade · View`)
        : L(`治理: 建议放宽 · 查看`, `Guard: Relax · View`);
      const title = Array.isArray(evo.reasons) && evo.reasons.length
        ? `${evo.reasons[0]} · ${L('点击在项目驾驶舱处理', 'Click to review in Project Cockpit')}`
        : L('点击在项目驾驶舱查看治理演化建议', 'Click to review governance suggestion in Cockpit');
      return { show: true, kind: evo.direction, label, title, sig: `1:${evo.direction}:${evo.fingerprint}` };
    }

    const rec = wfPolicy.source === 'default' ? wfPolicy.recommendation || null : null;
    if (rec && !isFpDismissed(project.dirPath, rec.fingerprint, wfPolicy)) {
      const modeLbl = formatModeLabel(rec.mode, Boolean(rec.plainLanguageMode));
      const isFresh = Boolean(pState.govOnboardingByProj?.[project.dirPath]);
      const label = L(`治理: 建议 ${modeLbl} · 查看`, `Guard: ${modeLbl} · View`);
      const title =
        (Array.isArray(rec.reasons) && rec.reasons.length ? `${rec.reasons[0]} · ` : '') +
        (isFresh
          ? L('新项目初始化 · 点击前往驾驶舱确认或定制规则', 'New project setup · Click to configure governance')
          : L('点击在项目驾驶舱确认或定制规则', 'Click to configure governance in Cockpit'));
      return {
        show: true,
        kind: isFresh ? 'onboarding' : 'init',
        label,
        title,
        sig: `1:${isFresh ? 'onboard' : 'init'}:${rec.fingerprint || rec.mode}`,
      };
    }

    return { show: false, sig: '0' };
  }

  return {
    buildCockpitGovernanceCardHtml,
    bindCockpitGovernanceEvents,
    getTopbarGovernanceChipState,
    warmProjectGovernanceStatus: fetchProjectWorkspaceStatus,
  };
}
