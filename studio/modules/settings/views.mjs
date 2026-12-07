/**
 * Pure HTML View Templates for MAGA Settings (L1 Overview -> L2/L3 Drill-down Pages).
 */
import {
  CAT_ICONS,
  ORCH_MINI_ICONS,
  SVG_CHEV_R,
  TIER_NAMES,
  TIER_ORDER,
  esc,
} from './constants.mjs';
import { resolveActiveWorkspacePath } from '../../core/env.mjs';
import { getAutonomyIconSvgHtml } from '../../shared/autonomy-icons.mjs';
import {
  isSameRepoAllowlistPath,
  normalizeRepoAllowlistPath,
  resolveAutonomyProfileState,
} from '../../shared/prefs-schema.mjs';
import { getRemoteL1Summary } from './remote-view.mjs';
import { renderUpdateCard } from './update-view.mjs';

export function getHostExecutorSummary(catalog, val, L) {
  if (val && val !== 0) {
    const hit = catalog.executors.find((e) => e.value === val);
    if (hit) return hit.label.replace(/^Gemini\s+\d+(?:\.\d+)?\s+/i, '');
  }
  return L('默认执行器', 'Default exec');
}

export function getViewMeta(view, L) {
  switch (view) {
    case 'l1':
      return { title: L('AGY Studio 设置', 'AGY Studio Settings'), parent: '' };
    case 'models':
      return { title: L('模型与思考', 'Models & Thinking'), parent: L('AGY Studio 设置', 'AGY Studio') };
    case 'models-tiers':
      return { title: L('按家族默认思考档位', 'Default Tier by Family'), parent: L('模型与思考', 'Models') };
    case 'models-hidden':
      return { title: L('隐藏不常用模型', 'Hidden Models'), parent: L('模型与思考', 'Models') };
    case 'models-opus-gate':
      return { title: L('审查关卡', 'Review Gate'), parent: L('自治档位', 'Autonomy') };
    case 'models-theme':
      return { title: L('Effort Bar 与主题皮肤', 'Effort Bar & Themes'), parent: L('模型与思考', 'Models') };
    case 'stream':
      return { title: L('对话与过程流', 'Conversation & Stream'), parent: L('AGY Studio 设置', 'AGY Studio') };
    case 'stream-auto-compact':
      return { title: L('智能压缩上下文', 'Auto-Compact'), parent: L('自治档位', 'Autonomy') };
    case 'workspace':
      return { title: L('工作区与面板', 'Workspace & Panels'), parent: L('AGY Studio 设置', 'AGY Studio') };
    case 'workspace-ai-suggestions':
      return { title: L('AI 对话建议', 'AI Chat Suggestions'), parent: L('工作区与面板', 'Workspace & Panels') };
    case 'workspace-git-workflow':
      return { title: L('Git 并行工作流', 'Git Workflow'), parent: L('工作区与面板', 'Workspace & Panels') };
    case 'remote':
      return { title: L('远程控制', 'Remote Control'), parent: L('AGY Studio 设置', 'AGY Studio') };
    case 'appearance':
      return { title: L('语言与外观', 'Language & Appearance'), parent: L('AGY Studio 设置', 'AGY Studio') };
    default:
      return { title: L('AGY Studio 设置', 'AGY Studio Settings'), parent: '' };
  }
}

export function renderSwitchRow(key, kind, title, desc, checked) {
  return `
      <div class="agy-ms-row">
        <div class="agy-ms-row-text">
          <div class="agy-ms-row-title">${esc(title)}</div>
          ${desc ? `<div class="agy-ms-row-desc">${esc(desc)}</div>` : ''}
        </div>
        <button type="button" class="agy-ms-switch" role="switch" data-ms-kind="${kind}" data-ms-key="${esc(key)}" aria-label="${esc(title)}" aria-checked="${checked ? 'true' : 'false'}"><span></span></button>
      </div>`;
}

export function renderSegRow(key, kind, title, desc, options, activeVal, wrap = false) {
  return `
      <div class="agy-ms-row${wrap ? ' is-stack' : ''}">
        <div class="agy-ms-row-text">
          <div class="agy-ms-row-title">${esc(title)}</div>
          ${desc ? `<div class="agy-ms-row-desc">${esc(desc)}</div>` : ''}
        </div>
        <div class="agy-ms-seg${wrap ? ' is-wrap' : ''}" role="radiogroup" aria-label="${esc(title)}">
          ${options
            .map(
              ([val, lbl]) =>
                `<button type="button" class="agy-ms-seg-btn" role="radio" data-ms-seg-kind="${kind}" data-ms-seg-key="${esc(key)}" data-ms-seg-val="${esc(val)}" aria-checked="${activeVal === val ? 'true' : 'false'}">${esc(lbl)}</button>`
            )
            .join('')}
        </div>
      </div>`;
}

export function renderDrillRow(targetView, title, desc, summary) {
  return `
      <button type="button" class="agy-ms-drill" data-ms-nav="${esc(targetView)}">
        <div class="agy-ms-row-text">
          <div class="agy-ms-row-title">${esc(title)}</div>
          ${desc ? `<div class="agy-ms-row-desc">${esc(desc)}</div>` : ''}
        </div>
        <span class="agy-ms-drill-end">
          <span class="agy-ms-summary">${esc(summary)}</span>
          ${SVG_CHEV_R}
        </span>
      </button>`;
}

export function renderOptGroup(key, title, options, activeVal, cols, withOrchIcon = false) {
  return `
      <div class="agy-ms-opt-group" data-opt-group="${esc(key)}">
        <div class="agy-ms-opt-label">${esc(title)}</div>
        <div class="agy-ms-opt-grid" data-cols="${cols}" role="radiogroup" aria-label="${esc(title)}">
          ${options
            .map(([val, lbl]) => {
              const iconHtml = withOrchIcon && ORCH_MINI_ICONS[val] ? ORCH_MINI_ICONS[val] : '';
              return `<button type="button" class="agy-ms-opt" role="radio" data-ms-seg-kind="studio" data-ms-seg-key="${esc(key)}" data-ms-seg-val="${esc(val)}" aria-checked="${activeVal === val ? 'true' : 'false'}">${iconHtml}<span>${esc(lbl)}</span></button>`;
            })
            .join('')}
        </div>
      </div>`;
}

export function renderAutonomyProfileSection(p, { state, L }) {
  const profileState = resolveAutonomyProfileState(p);
  const activeProfile = profileState.baseProfile;
  const isCustom = profileState.isCustom;
  const advOpen = state?.autonomyAdvancedOpen === true;

  const profiles = [
    {
      id: 'solo',
      name: L('Solo · 专注', 'Solo'),
      tag: '',
      desc: L('最小打扰，保留异常续跑与 G 换窗', 'Minimal noise · Resume & G handoff'),
      traits: L('审查关 · 温和压缩', 'Review off · Semi compact'),
    },
    {
      id: 'guarded',
      name: L('Guarded · 护航', 'Guarded'),
      tag: L('默认', 'Default'),
      desc: L('低摩擦安全流，非阻断底栏提示', 'Low-friction guardrails · Non-blocking'),
      traits: L('半自动审查 · 半自动压缩', 'Semi review · Semi compact'),
    },
    {
      id: 'fleet',
      name: L('Fleet · 舰队', 'Fleet'),
      tag: '',
      desc: L('多仓重度并行，非阻断复核建议与热瘦身', 'Multi-repo parallel · Review suggestions & hot compact'),
      traits: L('非阻断审查 · 80% 热压缩', 'Non-blocking review · 80% compact'),
    },
  ];

  const opusModeLbl =
    p.opusGateMode === 'auto' ? L('自动', 'Auto') : p.opusGateMode === 'off' ? L('关', 'Off') : L('半自动', 'Semi');
  const acModeLbl =
    p.autoCompactMode === 'auto' ? L('自动', 'Auto') : p.autoCompactMode === 'off' ? L('关', 'Off') : L('半自动', 'Semi');
  const modelLbl =
    p.opusGateModel === 'carbon' ? 'Carbon High' : p.opusGateModel === 'codex' ? 'Codex' : 'Opus High';
  const acMin = Math.max(1, Math.round((p.autoCompactMinWaitSec ?? 300) / 60));
  const advSummary = `${L('审查', 'Review')}: ${opusModeLbl} · ${L('压缩', 'Compact')}: ${acModeLbl} · ${L('锁与换窗', 'Locks')}: ${
    p.anchorsMode === 'off' ? L('关', 'Off') : L('开', 'On')
  }`;

  const advBodyHtml = advOpen
    ? `<div class="agy-ms-adv-body" data-ms-adv-body="1">
        ${renderSegRow(
          'opusGateMode',
          'studio',
          L('审查关卡模式', 'Review Gate Mode'),
          L('关闭停用；半自动仅底栏轻提示；受控自动在配额健康时通过 /swarm 复核', 'Off disables; Semi shows calm dock cues; Auto triggers quota-guarded /swarm reviews'),
          [
            ['off', L('关闭', 'Off')],
            ['semi', L('半自动', 'Semi')],
            ['auto', L('自动', 'Auto')],
          ],
          p.opusGateMode || 'semi'
        )}
        ${renderSegRow(
          'opusGateModel',
          'studio',
          L('审查模型 (High)', 'Review Model (High)'),
          L('跨模型把关默认模型，切换档位时保留你的选择', 'Preferred reviewer model; preserved across profile switches'),
          [
            ['carbon', 'Carbon High'],
            ['opus', 'Opus High'],
            ['codex', 'Codex'],
          ],
          p.opusGateModel === 'carbon' ? 'carbon' : p.opusGateModel === 'codex' ? 'codex' : 'opus'
        )}
        ${renderDrillRow(
          'models-opus-gate',
          L('审查配额熔断与触发节点', 'Review Quota Floors & Checkpoints'),
          L('配置 5h/周配额熔断水位、单会话上限与 plan/risk/debug/stop 节点', 'Fine-tune 5h/weekly quota floors, session cap & checkpoint triggers'),
          p.opusGateModel === 'codex' ? 'Codex · External CLI' : `${modelLbl} · 5h≥${p.opusGateMinQuota5hPct ?? 20}%`
        )}
        ${renderSegRow(
          'autoCompactMode',
          'studio',
          L('智能压缩模式', 'Auto-Compact Mode'),
          L('半自动在底栏建议；全自动在回合落定且无草稿时趁热执行 /compact', 'Semi suggests in dock; Auto runs /compact silently when idle & draft-free'),
          [
            ['off', L('关闭', 'Off')],
            ['semi', L('半自动', 'Semi')],
            ['auto', L('全自动', 'Auto')],
          ],
          p.autoCompactMode || 'semi'
        )}
        ${renderDrillRow(
          'stream-auto-compact',
          L('压缩阈值与触发条件', 'Compaction Thresholds & Triggers'),
          L('配置长等待阈值、定时器时长、高水位保护与原生插件同步', 'Fine-tune context %, timer wait, high-water guard & plugin sync'),
          `≥${p.autoCompactThresholdPct ?? 50}% / ${acMin}m`
        )}
        ${renderSegRow(
          'anchorsMode',
          'studio',
          L('压缩代数换窗与确定性锁 (Handoff & Locks)', 'Compaction Handoff & Locks'),
          L('追踪 G 压缩代数、提供 G≥3 一键无损换窗，并守护仓库内 .agents/locks.json 与动作死循环升级', 'Tracks compaction G, 1-click milestone handoff at G>=3, .agents/locks.json guards & loop escalation'),
          [
            ['off', L('关闭', 'Off')],
            ['semi', L('半自动', 'Semi-auto')],
          ],
          p.anchorsMode || 'semi'
        )}
        ${renderSegRow(
          'fleetVerifyMode',
          'studio',
          L('工作树验收与合入提醒 (Verify & Land)', 'Worktree Verify & Land Signal'),
          L('半自动在可安全合入或发现跨工作树冲突时于胶囊提示；全自动额外检查已提交未测试分支', 'Semi surfaces Ready-to-Land & Collision signals when settled; Auto also flags unverified committed branches'),
          [
            ['off', L('关闭', 'Off')],
            ['semi', L('半自动', 'Semi')],
            ['auto', L('全自动', 'Auto')],
          ],
          p.fleetVerifyMode || 'semi'
        )}
        ${renderSwitchRow(
          'resumeBannerEnabled',
          'studio',
          L('中断恢复提示 (Resume)', 'Interrupted Task Resume'),
          L('检测到对话因崩溃、超时或网络意外中断时在底栏胶囊高亮一键续跑', 'Highlights Resume in the unified dock capsule when a run terminates mid-task'),
          p.resumeBannerEnabled !== false
        )}
      </div>`
    : '';

  return `
      <div class="agy-ms-sec-hdr agy-ms-sec-hdr-row">
        <span>${esc(L('自治档位', 'Autonomy Profile'))}</span>
        ${
          isCustom
            ? `<span class="agy-ms-prof-custom-wrap">
                <span class="agy-ms-prof-custom-badge" data-ms-profile-custom="1">${esc(L('自定义覆盖', 'Custom'))}</span>
                <button type="button" class="agy-ms-link-btn" data-ms-action="reset-autonomy-profile">${esc(L('还原预设', 'Reset'))}</button>
              </span>`
            : ''
        }
      </div>
      <div class="agy-ms-card agy-ms-profile-shell">
        <div class="agy-ms-profile-grid" role="radiogroup" aria-label="${esc(L('自治档位预设', 'Autonomy Profile Presets'))}">
          ${profiles
            .map((prof) => {
              const active = activeProfile === prof.id;
              return `<button type="button" class="agy-ms-profile-card${active ? ' is-active' : ''}" role="radio" data-ms-profile="${prof.id}" aria-checked="${active ? 'true' : 'false'}" data-custom="${active && isCustom ? '1' : '0'}">
                <span class="agy-ms-profile-top">
                  <span class="agy-ms-profile-name-wrap">
                    <span class="agy-ms-profile-ico" aria-hidden="true">${getAutonomyIconSvgHtml(prof.id, { size: 13.5, className: 'agy-ms-profile-svg' })}</span>
                    <span class="agy-ms-profile-name">${esc(prof.name)}</span>
                  </span>
                  ${prof.tag ? `<span class="agy-ms-profile-tag">${esc(prof.tag)}</span>` : ''}
                </span>
                <span class="agy-ms-profile-desc">${esc(prof.desc)}</span>
                <span class="agy-ms-profile-traits">${esc(prof.traits)}</span>
              </button>`;
            })
            .join('')}
        </div>
        <div class="agy-ms-adv-wrap" data-open="${advOpen ? '1' : '0'}">
          <button type="button" class="agy-ms-adv-toggle" data-ms-action="toggle-autonomy-advanced" aria-expanded="${advOpen ? 'true' : 'false'}">
            <span class="agy-ms-adv-left">
              <span class="agy-ms-adv-chev" aria-hidden="true">${advOpen ? '▾' : '▸'}</span>
              <span class="agy-ms-adv-title">${esc(L('高级自治覆盖', 'Advanced Overrides'))}</span>
              ${isCustom ? `<span class="agy-ms-adv-dot" title="${esc(L('已修改档位默认值', 'Customized from preset'))}"></span>` : ''}
            </span>
            <span class="agy-ms-adv-sum">${esc(advSummary)}</span>
          </button>
          ${advBodyHtml}
        </div>
      </div>`;
}

export function renderL1(p, base, catalog, { studioPrefs, state, L }) {
  const execVal = studioPrefs.getHostPref('orchestratorExecutorModel');
  const hiddenCount = p.customizeModelList ? p.hiddenModels.length : 0;
  const modelsSummary = `${getHostExecutorSummary(catalog, execVal, L)}${
    hiddenCount > 0 ? ` · ${L(`隐藏 ${hiddenCount}`, `${hiddenCount} hidden`)}` : ''
  }`;

  const stepMode = studioPrefs.getStepStreamMode();
  const stepLabels = {
    inline: L('保留简报', 'Inline Briefs'),
    expanded: L('保留简报', 'Inline Briefs'),
    compact: L('紧凑折叠', 'Compact'),
    verbose: L('全量详细', 'Verbose'),
  };
  const streamSummary = `${
    p.hideThinkingProse ? L('隐藏思考正文', 'Thought hidden') : L('显示思考正文', 'Thought shown')
  } · ${stepLabels[stepMode] || stepLabels.inline}`;

  const wsSummary = `${
    p.overviewUsageEnabled ? L('用量开', 'Usage on') : L('用量关', 'Usage off')
  } · ${
    base.modules?.claudeUxHideSidebarProjects === true
      ? L('最近对话', 'Recents')
      : p.sidebarProjectCapEnabled !== false
        ? L(`上限 ${p.sidebarProjectMaxPerProject || '∞'}/${p.sidebarProjectMaxTotal || '∞'}`, `Cap ${p.sidebarProjectMaxPerProject || '∞'}/${p.sidebarProjectMaxTotal || '∞'}`)
        : L('原生分组', 'Native')
  }`;

  const motionLabels = { full: L('完整', 'Full'), reduced: L('精简', 'Reduced'), off: L('关闭', 'Off') };
  const appSummary = `${base.modules?.i18n ? '中文' : 'EN'} · ${base.cjkFontScale || '95'}% · ${motionLabels[p.motionLevel] || 'Full'}`;

  const remoteSummary = getRemoteL1Summary(state, L);
  const cats = [
    ['models', L('模型与思考', 'Models & Thinking'), L('胶囊显示、家族档位、隐藏模型、主题与执行器', 'Capsule UI, family tiers, hidden list, themes & executor'), modelsSummary],
    ['stream', L('对话与过程流', 'Conversation & Stream'), L('思考正文、工具细节收起、置顶步骤计划与代码折叠', 'Thinking prose, tool collapse, pinned step plan & code folding'), streamSummary],
    ['workspace', L('工作区与面板', 'Workspace & Panels'), L('用量统计、子代理胶囊、侧栏与项目增强', 'Usage card, subagents, sidebar & Projects'), wsSummary],
    ['remote', L('远程控制', 'Remote Control'), L('本机网关开关、Cloudflare 域通道、扫码配对与设备吊销', 'Gateway switch, Cloudflare tunnel, QR pairing & devices'), remoteSummary],
    ['appearance', L('语言与外观', 'Language & Appearance'), L('界面语言、中文字体字高与动效强度', 'UI language, CJK optical scale & motion'), appSummary],
  ];

  return `
      ${renderAutonomyProfileSection(p, { state, L })}

      <div class="agy-ms-sec-hdr">${esc(L('功能模块', 'Modules'))}</div>
      <div class="agy-ms-card">
        ${cats
          .map(
            ([id, title, desc, sum]) => `
          <button type="button" class="agy-ms-cat" data-ms-nav="${id}">
            <span class="agy-ms-cat-main">
              <span class="agy-ms-cat-ico">${CAT_ICONS[id] || ''}</span>
              <span class="agy-ms-row-text">
                <span class="agy-ms-row-title" style="display:block">${esc(title)}</span>
                <span class="agy-ms-row-desc" style="display:block">${esc(desc)}</span>
              </span>
            </span>
            <span class="agy-ms-drill-end">
              <span class="agy-ms-summary">${esc(sum)}</span>
              ${SVG_CHEV_R}
            </span>
          </button>`
          )
          .join('')}
      </div>

      <div class="agy-ms-sec-hdr">${esc(L('配置管理', 'Configuration'))}</div>
      <div class="agy-ms-card">
        <div class="agy-ms-tools">
          <button type="button" class="agy-ms-btn" data-ms-action="export">${esc(L('导出配置', 'Export JSON'))}</button>
          <button type="button" class="agy-ms-btn" data-ms-action="import">${esc(L('导入配置', 'Import JSON'))}</button>
          <button type="button" class="agy-ms-btn is-danger" data-ms-action="reset-arm" style="margin-left:auto">${esc(L('恢复默认', 'Reset Defaults'))}</button>
          <input type="file" data-ms-file-input accept="application/json,.json" hidden />
          ${
            state.resetArmed
              ? `<div class="agy-ms-reset-confirm">
                  <span>${esc(L('确认将 AGY Studio、外观与默认模型恢复为出厂推荐设置？', 'Reset all AGY Studio, layout & host model preferences to defaults?'))}</span>
                  <span style="display:inline-flex;gap:6px;flex-shrink:0">
                    <button type="button" class="agy-ms-btn" data-ms-action="reset-cancel">${esc(L('取消', 'Cancel'))}</button>
                    <button type="button" class="agy-ms-btn is-danger-solid" data-ms-action="reset-confirm">${esc(L('确认重置', 'Confirm Reset'))}</button>
                  </span>
                </div>`
              : ''
          }
        </div>
      </div>

      ${renderUpdateCard(state, L)}

      <div class="agy-ms-foot-meta">
        <span>AGY Studio${state?.updateVersionInfo?.local?.version && state.updateVersionInfo.local.version !== '0.0.0' ? ` v${esc(state.updateVersionInfo.local.version)}` : ' · agy-studio'}</span>
        <span>${esc(L('改动即时生效并自动保存', 'Instant & persistent'))}</span>
      </div>`;
}

export function renderL2Models(p, catalog, { studioPrefs, state, L, renderCapsulePreviewHtml }) {
  const hostStoreReady = Boolean(studioPrefs.discoverHostPrefStore());
  const execVal = studioPrefs.getHostPref('orchestratorExecutorModel') ?? 0;

  const execOpts = [
    { value: 0, label: L('跟随系统默认', 'System Default') },
    ...catalog.executors,
  ];
  if (execVal && !execOpts.some((o) => o.value === execVal)) {
    execOpts.push({ value: execVal, label: `${L('模型', 'Model')} #${execVal}` });
  }

  const tierCount = Object.keys(p.defaultTierByFamily || {}).length;
  const hiddenSum = p.customizeModelList
    ? L(`隐藏 ${p.hiddenModels.length} 项`, `${p.hiddenModels.length} hidden`)
    : L('全部显示', 'All shown');

  const capsuleTabHtml = `
      ${renderSwitchRow('showEffortBar', 'studio', L('显示思考强度条 (Effort Bar)', 'Show Effort Slider Bar'), L('打开模型菜单时显示顶部连续思考强度滑块与 Orchestrator 开关', 'Displays the interactive effort slider & Orchestrator toggle'), p.showEffortBar)}
      ${renderSwitchRow('showModelDots', 'studio', L('显示模型品牌色点', 'Show Model Accent Dots'), L('在底栏胶囊与菜单行前显示模型品牌识别圆点', 'Shows brand-colored accent dot beside model names'), p.showModelDots)}
      ${renderSwitchRow('hideModelTags', 'studio', L('隐藏角标标签 (New / Leaving Soon)', 'Hide Model Badges'), L('精简模型菜单中的辅助营销/下线角标', 'Hides New / Leaving Soon tag pills in model menu'), p.hideModelTags)}
      ${renderSwitchRow('hideDefaultEffort', 'studio', L('精简默认档位辅助文字', 'Hide Default Effort Sub-labels'), L('保持菜单行干净，仅在需要时展示次级档位文本', 'Keeps menu rows clean without extra effort tag pills'), p.hideDefaultEffort)}`;

  const showGemini = p.effortTheme === 'auto' || p.effortTheme === 'gemini';
  const showClaude = p.effortTheme === 'auto' || p.effortTheme === 'claude';
  const showCodex = p.effortTheme === 'codex';

  const sliderTabHtml = [
    renderOptGroup(
      'effortTheme',
      L('样式模式', 'Theme Mode'),
      [
        ['auto', L('跟随模型', 'Follow')],
        ['gemini', 'Gemini'],
        ['claude', 'Claude'],
        ['codex', 'Codex'],
      ],
      p.effortTheme,
      4
    ),
    showGemini
      ? renderOptGroup(
          'geminiTheme',
          L('Gemini 主题', 'Gemini Theme'),
          [
            ['physical', L('物理本征', 'Physical')],
            ['ribbon', L('丝滑光带', 'Ribbon')],
            ['nebula', L('星云粒子', 'Nebula')],
          ],
          p.geminiTheme,
          3
        )
      : '',
    showClaude
      ? renderOptGroup(
          'claudeTheme',
          L('Claude 主题', 'Claude Theme'),
          [
            ['matrix', L('像素矩阵', 'Matrix')],
            ['bars', L('诗行织纹', 'Verse weave')],
            ['spark', L('星芒散落', 'Starburst')],
          ],
          p.claudeTheme,
          3
        )
      : '',
    showCodex
      ? renderOptGroup(
          'codexTheme',
          L('Codex 主题', 'Codex Theme'),
          [
            ['nebula', L('星云充能', 'Nebula')],
            ['beam', L('流光边界', 'Border beam')],
            ['orb', L('液态流珠', 'Liquid orb')],
          ],
          p.codexTheme,
          3
        )
      : '',
    renderOptGroup(
      'effortTicks',
      L('已到达档位刻度点', 'Reached Tier Marks'),
      [
        ['highlight', L('亮白显示', 'Bright')],
        ['dim', L('全部同色', 'Dim')],
        ['hidden', L('隐藏', 'Hidden')],
      ],
      p.effortTicks,
      3
    ),
  ].join('');

  const orchTabHtml = [
    renderOptGroup(
      'orchestratorMode',
      L('动效模式', 'Effect Mode'),
      [
        ['follow', L('跟随主题', 'Follow theme')],
        ['dock', L('指挥舱', 'Command dock')],
        ['custom3d', L('指定样式', 'Custom')],
      ],
      p.orchestratorMode,
      3
    ),
    p.orchestratorMode === 'custom3d'
      ? renderOptGroup(
          'orchestrator3dStyle',
          L('指定样式', 'Custom Style'),
          [
            ['chamber', L('磁约束腔', 'Chamber')],
            ['helix', L('螺旋星流', 'Helix')],
            ['orbital', L('双核星轨', 'Orbital')],
            ['c-matrix', L('曲面点阵', 'Matrix 3D')],
            ['c-louver', L('动态光栅', 'Louver')],
            ['c-spark', L('✦ 星花轨', '✦ Spark')],
            ['nebula', L('星云充能', 'Nebula')],
            ['beam', L('流光边界', 'Border beam')],
            ['orb', L('液态流珠', 'Liquid orb')],
          ],
          p.orchestrator3dStyle,
          3
        )
      : '',
    renderOptGroup(
      'orchestratorIcon',
      L('Orchestrator 图标', 'Orchestrator Icon'),
      [
        ['prism', L('棱镜分流', 'Prism')],
        ['gravity', L('引力核心', 'Gravity')],
        ['semicircle', L('扇形声部', 'Fan')],
        ['none', L('无', 'None')],
      ],
      p.orchestratorIcon,
      2,
      true
    ),
  ].join('');

  const activeTabHtml =
    state.fxStudioTab === 'slider' ? sliderTabHtml : state.fxStudioTab === 'orch' ? orchTabHtml : capsuleTabHtml;

  return `
      <div class="agy-ms-sec-hdr">${esc(L('胶囊与视觉主题', 'Capsule & Visual Themes'))}</div>
      <div class="agy-ms-card">
        ${renderCapsulePreviewHtml(p)}
        <div class="agy-ms-card-tabs">
          <div class="agy-ms-tabs is-3" role="tablist" aria-label="${esc(L('胶囊与主题配置分页', 'Capsule & theme tabs'))}">
            <button type="button" class="agy-ms-tab" role="tab" data-ms-studio-tab="capsule" aria-selected="${state.fxStudioTab === 'capsule' ? 'true' : 'false'}">${esc(L('胶囊显示', 'Capsule'))}</button>
            <button type="button" class="agy-ms-tab" role="tab" data-ms-studio-tab="slider" aria-selected="${state.fxStudioTab === 'slider' ? 'true' : 'false'}">${esc(L('滑条样式', 'Slider'))}</button>
            <button type="button" class="agy-ms-tab" role="tab" data-ms-studio-tab="orch" aria-selected="${state.fxStudioTab === 'orch' ? 'true' : 'false'}">Orchestrator</button>
          </div>
        </div>
        ${activeTabHtml}
      </div>

      <div class="agy-ms-sec-hdr">${esc(L('档位与模型列表', 'Tiers & Model List'))}</div>
      <div class="agy-ms-card">
        ${renderDrillRow(
          'models-tiers',
          L('按模型家族默认思考档位', 'Default Tier by Model Family'),
          L('在模型菜单切换不同家族时默认选中的思考强度', 'Initial effort tier when picking a model family'),
          L(`已设 ${tierCount} 项`, `${tierCount} set`)
        )}
        ${renderDrillRow(
          'models-hidden',
          L('隐藏不常用模型', 'Hide Unused Models'),
          L('动态勾选账号模型即可在底部选择器中隐藏', 'Hide rarely used models from the bottom picker'),
          hiddenSum
        )}
      </div>

      <div class="agy-ms-sec-hdr">${esc(L('Orchestrator 执行器（重启持久保留）', 'Orchestrator Executor (Persistent)'))}</div>
      <div class="agy-ms-card">
        <div class="agy-ms-row is-stack">
          <div class="agy-ms-row-text">
            <div class="agy-ms-row-title">${esc(L('Orchestrator 执行器模型', 'Orchestrator Executor Model'))}</div>
            <div class="agy-ms-row-desc">${esc(L('开启 Orchestrator 开关后，负责执行搜索、编辑、构建与验证步骤的轻量模型', 'Faster model handling routine execution steps when Orchestrator is enabled'))}</div>
          </div>
          <select class="agy-ms-select" data-ms-host="orchestratorExecutorModel" ${!hostStoreReady ? 'disabled' : ''}>
            ${execOpts
              .map(
                (o) =>
                  `<option value="${o.value}" ${Number(execVal) === Number(o.value) ? 'selected' : ''}>${esc(o.label)}</option>`
              )
              .join('')}
          </select>
        </div>
      </div>`;
}

export function renderL3ModelTiers(p, catalog, { L }) {
  const multiFamilies = catalog.families.filter((f) => f.isMultiTier);
  const tierMap = p.defaultTierByFamily || {};
  if (!multiFamilies.length) {
    return `<div class="agy-ms-card"><div class="agy-ms-row"><div class="agy-ms-row-desc">${esc(
      L('当前页面暂无模型列表信息，请先打开任意对话视图后再试。', 'No model catalog cached yet. Open any conversation view once to load your account models.')
    )}</div></div></div>`;
  }

  const rows = multiFamilies
    .map((fam) => {
      const seenTiers = new Set(fam.items.map((i) => i.tier).filter(Boolean));
      const tiers = TIER_ORDER.filter((t) => seenTiers.has(t));
      const curTier =
        (typeof tierMap[fam.name] === 'string' && seenTiers.has(tierMap[fam.name].toLowerCase())
          ? tierMap[fam.name].toLowerCase()
          : '') || (/\bneon\b/i.test(fam.name) && seenTiers.has('high') ? 'high' : seenTiers.has('medium') ? 'medium' : tiers[0]);
      return renderSegRow(
        fam.name,
        'tier',
        fam.name,
        '',
        tiers.map((t) => [t, TIER_NAMES[t] || t]),
        curTier,
        true
      );
    })
    .join('');

  return `
      <div class="agy-ms-card">
        <div class="agy-ms-toolbar">
          <span class="agy-ms-row-desc" style="margin:0">${esc(L('点击模型家族行时的默认档位', 'Default tier when clicking a family row'))}</span>
          <button type="button" class="agy-ms-link-btn" data-ms-action="reset-tiers">${esc(L('恢复推荐', 'Reset'))}</button>
        </div>
        ${rows}
      </div>`;
}

export function renderL3HiddenModels(p, catalog, { L }) {
  const hiddenSet = new Set(p.hiddenModels || []);
  const allFamilies = catalog.families || [];
  const listHtml = allFamilies.length
    ? allFamilies
        .map((fam) => {
          const key = fam.displayName;
          const isHidden = hiddenSet.has(key);
          return `
              <button type="button" class="agy-ms-model-item" data-ms-hide-model="${esc(key)}" aria-pressed="${isHidden ? 'true' : 'false'}">
                <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(key)}</span>
                <span class="agy-ms-model-badge">${esc(isHidden ? L('已隐藏', 'Hidden') : L('显示中', 'Visible'))}</span>
              </button>`;
        })
        .join('')
    : `<div class="agy-ms-row"><div class="agy-ms-row-desc">${esc(
        L('暂无模型目录缓存，请先打开任意对话视图。', 'No model list cached yet. Open any conversation view first.')
      )}</div></div>`;

  return `
      <div class="agy-ms-card">
        ${renderSwitchRow('customizeModelList', 'studio', L('启用隐藏模型过滤', 'Enable Model Hiding'), L('关闭后暂时展示全部模型，保留以下勾选记录', 'Temporarily show all models while preserving selections'), p.customizeModelList)}
      </div>
      <div class="agy-ms-card">
        <div class="agy-ms-toolbar">
          <span class="agy-ms-row-desc" style="margin:0">${esc(L(`已隐藏 ${hiddenSet.size} / ${allFamilies.length}`, `Hidden ${hiddenSet.size} / ${allFamilies.length}`))}</span>
          <button type="button" class="agy-ms-link-btn" data-ms-action="show-all-models">${esc(L('全部显示', 'Show All'))}</button>
        </div>
        ${listHtml}
      </div>`;
}

function renderCodexStatusRow(state, L) {
  const cs = state?.codexStatus || null;
  const loading = Boolean(state?.codexLoading);
  let badgeTone = 'muted';
  let badgeText = loading ? L('检测中…', 'Probing…') : L('待检测', 'Not probed');
  let summaryLine = loading
    ? L('正在检测 Codex CLI、传输通道与配额…', 'Probing Codex CLI, transport & quota…')
    : L('点击刷新查看 CLI 版本、传输模式与近 7 天统计', 'Click Refresh to inspect CLI version, transport & 7d stats');

  if (cs) {
    badgeTone = cs.codexAvailable ? (cs.isThirdPartyRelay ? 'warn' : 'ok') : 'err';
    const prov = cs.provider || cs.transport?.providerId || '';
    const modeLbl = cs.isThirdPartyRelay ? 'Relay' : 'Direct';
    badgeText = prov ? `${prov} · ${modeLbl}` : modeLbl;
    const cliPart = cs.codexAvailable ? (cs.codexVersion || 'codex') : L('未检测到 codex CLI', 'codex CLI unavailable');
    const oq = cs.officialQuota;
    const tel = cs.telemetry || {};
    const runs7d = Number(tel.last7dRuns ?? tel.totalRuns ?? 0);
    const usd7d = Number(tel.last7dEstimatedUsd || 0).toFixed(2);
    const telPart = L(`7d: ${runs7d} 次 · ~$${usd7d}`, `7d: ${runs7d} runs · ~$${usd7d}`);
    if (oq?.available) {
      const p5 = oq.primary && Number.isFinite(oq.primary.remainingPct) ? `${Math.round(oq.primary.remainingPct)}%` : '—';
      const p7 = oq.secondary && Number.isFinite(oq.secondary.remainingPct) ? `${Math.round(oq.secondary.remainingPct)}%` : '—';
      const plan = oq.planType ? ` (${oq.planType})` : '';
      const quotaPart = L(`官方配额${plan}: 5h 剩 ${p5} · 7d 剩 ${p7}`, `Official${plan}: 5h ${p5} · 7d ${p7} left`);
      summaryLine = `${cliPart} · ${quotaPart}`;
    } else {
      summaryLine = `${cliPart} · ${telPart}`;
    }
  }

  return `
      <div class="agy-ms-row" data-ms-codex-status="1">
        <div class="agy-ms-row-text">
          <div class="agy-ms-row-title">${esc(L('Codex CLI 状态与配额', 'Codex CLI Status & Quota'))}</div>
          <div class="agy-ms-row-desc">${esc(summaryLine)}</div>
        </div>
        <span class="agy-ms-remote-dev-actions">
          <span class="agy-ms-remote-pill" data-tone="${esc(badgeTone)}"><span class="agy-ms-remote-dot"></span>${esc(badgeText)}</span>
          <button type="button" class="agy-ms-btn" data-ms-codex-refresh="1"${loading ? ' disabled' : ''}>${esc(loading ? L('刷新中', 'Checking') : L('刷新', 'Refresh'))}</button>
        </span>
      </div>`;
}

export function renderL3OpusGate(p, { state, L, activeRepoPath } = {}) {
  const cp = p.opusGateCheckpoints || { plan: true, risk: true, debug: true, stop: true };
  const selectedModel = p.opusGateModel === 'carbon' ? 'carbon' : p.opusGateModel === 'codex' ? 'codex' : 'opus';
  const poolName = selectedModel === 'carbon' ? 'Gemini' : selectedModel === 'codex' ? 'Codex CLI' : 'Claude';
  const relayRepos = Array.isArray(p.codexRelayAllowedRepos) ? p.codexRelayAllowedRepos : [];
  const currentRepo = normalizeRepoAllowlistPath(
    typeof activeRepoPath === 'string' ? activeRepoPath : resolveActiveWorkspacePath()
  );
  const isCurrentAllowed = Boolean(currentRepo && relayRepos.some((repo) => isSameRepoAllowlistPath(repo, currentRepo)));
  const relaySummary = relayRepos.length
    ? relayRepos
        .map(
          (repo) =>
            `<code>${esc(repo)}</code> <button type="button" class="agy-ms-link-btn" data-ms-codex-remove-repo="${esc(repo)}" aria-label="${esc(L(`移除 ${repo}`, `Remove ${repo}`))}">×</button>`
        )
        .join(' · ')
    : esc(L('未配置（使用官方 OpenAI 时无需配置）', 'None configured (not required for official OpenAI endpoints)'));
  const relayControlHtml = currentRepo
    ? `<div class="agy-ms-input-row">
        <button type="button" class="agy-ms-btn${isCurrentAllowed ? ' is-danger' : ''}" data-ms-action="codex-toggle-current-repo" data-ms-repo="${esc(currentRepo)}">${esc(isCurrentAllowed ? L('移除当前仓库', 'Remove Current Repo') : L('授权当前仓库', 'Allow Current Repo'))}</button>
        <span class="agy-ms-row-desc">${esc(currentRepo)}</span>
      </div>`
    : `<div class="agy-ms-input-row">
        <input type="text" class="agy-ms-input" data-ms-codex-repo-input="1" spellcheck="false" placeholder="${esc(L('输入仓库绝对路径，如 /path/to/repo', 'Absolute repo path, e.g. /path/to/repo'))}" />
        <button type="button" class="agy-ms-btn" data-ms-action="codex-add-repo">${esc(L('添加', 'Add'))}</button>
      </div>`;
  return `
      <div class="agy-ms-sec-hdr">${esc(L('协同策略', 'Orchestration Policy'))}</div>
      <div class="agy-ms-card">
        ${renderSegRow(
          'opusGateMode',
          'studio',
          L('工作模式', 'Gate Mode'),
          L('半自动零阻断，仅在底栏亮起按需审查胶囊；受控自动在配额健康时对复杂方案及收尾节点通过 /swarm 自动派发只读审查，并在活跃仓库生效（除非仓库治理显式设为关闭或由用户锁定）', 'Semi-auto is non-blocking (dock pill only); Auto runs quota-guarded /swarm reviews on complex plans & checkpoints across active repos unless disabled or user-pinned in project governance'),
          [
            ['off', L('关闭', 'Off')],
            ['semi', L('半自动', 'Semi-auto')],
            ['auto', L('受控自动', 'Auto')],
          ],
          p.opusGateMode || 'semi'
        )}
        ${renderSegRow(
          'opusGateModel',
          'studio',
          L('审查模型 (锁定 High)', 'Review Model (High)'),
          L('选择关键节点把关模型（Carbon / Opus 固定 High 并受配额熔断；Codex 调用外部 Codex CLI 只读审查）', 'Choose checkpoint reviewer (Carbon / Opus use High + quota breaker; Codex dispatches read-only external Codex CLI)'),
          [
            ['carbon', 'Carbon High'],
            ['opus', 'Opus High'],
            ['codex', 'Codex'],
          ],
          selectedModel
        )}
      </div>

      <div class="agy-ms-sec-hdr">${esc(L('Codex CLI 插件 (Opt-in)', 'Codex CLI Plugin (Opt-in)'))}</div>
      <div class="agy-ms-card">
        ${renderSwitchRow(
          'codexPluginEnabled',
          'studio',
          L('启用 maga-codex 只读审查插件', 'Enable maga-codex Review Plugin'),
          L('默认关闭（Opt-in）。启用后注册只读 MCP 工具 codex_review，复用本机 ~/.codex/ 登录态，绝不复制 auth.json', 'Off by default (opt-in). Syncs read-only codex_review MCP tool reusing local ~/.codex/ auth without copying secrets'),
          Boolean(p.codexPluginEnabled)
        )}
        ${renderSwitchRow(
          'codexExecEnabled',
          'studio',
          L('启用 codex_exec 工作树隔离执行 (Phase 2)', 'Enable codex_exec Worktree Execution (Phase 2)'),
          L('默认关闭。需同时开启上方插件；仅在独立 Git worktree 非受保护分支内以 --sandbox workspace-write 执行并自动做范围审计', 'Off by default. Requires plugin enabled; runs only inside linked non-protected Git worktrees under --sandbox workspace-write with diff scope audit'),
          Boolean(p.codexExecEnabled)
        )}
        ${renderCodexStatusRow(state, L)}
        <div class="agy-ms-row is-stack">
          <div class="agy-ms-row-text">
            <div class="agy-ms-row-title">${esc(L('第三方中转站授权仓库白名单 (codexRelayAllowedRepos)', 'Third-Party Relay Repo Allowlist (codexRelayAllowedRepos)'))}</div>
            <div class="agy-ms-row-desc">${relaySummary}</div>
          </div>
          ${relayControlHtml}
        </div>
      </div>

      <div class="agy-ms-sec-hdr">${esc(L('关键把关节点', 'Checkpoint Triggers'))}</div>
      <div class="agy-ms-card">
        ${renderSwitchRow('plan', 'opus-cp', L('方案定型门禁', 'Plan Gate'), L('复杂改造前由审查模型评审架构与边界', 'Review architecture & invariants before large edits'), cp.plan !== false)}
        ${renderSwitchRow('risk', 'opus-cp', L('高风险改动审计', 'Risk Diff Gate'), L('触及核心调度器、Daemon、构建或安全路径时审计', 'Audit edits touching kernel, daemon, build, or security paths'), cp.risk !== false)}
        ${renderSwitchRow('debug', 'opus-cp', L('连续报错升级排障', 'Debug Escalation'), L('命令连续失败 2 次以上时调度审查模型定位根因', 'Escalate to reviewer after >=2 consecutive command errors'), cp.debug !== false)}
        ${renderSwitchRow('stop', 'opus-cp', L('收尾 / 发布前终审', 'Pre-Stop Final Audit'), L('改动规模较大且准备结束前做只读 P0/P1/P2 终审', 'Read-only final audit on substantial diffs before stopping'), cp.stop !== false)}
      </div>

      <div class="agy-ms-sec-hdr">${esc(L('配额熔断与限流', 'Quota Circuit Breaker'))}</div>
      <div class="agy-ms-card">
        ${
          selectedModel === 'codex'
            ? `<div class="agy-ms-row"><div class="agy-ms-row-desc">${esc(L('当前已选择 Codex：外部 Codex CLI 池独立计费，不消耗 Claude / Gemini 配额（以下水位仅在切回 Carbon / Opus 时生效）。', 'Codex selected: runs on your external Codex CLI pool with 0 Claude / Gemini quota cost (floors below apply only to Carbon / Opus).'))}</div></div>`
            : ''
        }
        ${renderSegRow(
          'opusGateMinQuota5hPct',
          'studio-num',
          L(`${poolName} 5h 熔断水位`, `${poolName} 5h Floor`),
          L(`低于当前审查模型 (${poolName}) 5h 剩余百分比时暂停自动拉起，仅保留手动入口`, `Pause auto-triggers below this ${poolName} 5h remaining %`),
          [
            ['10', '10%'],
            ['20', '20%'],
            ['30', '30%'],
            ['40', '40%'],
          ],
          String(p.opusGateMinQuota5hPct ?? 20)
        )}
        ${renderSegRow(
          'opusGateMinQuotaWeeklyPct',
          'studio-num',
          L(`${poolName} 周配额熔断水位`, `${poolName} Weekly Floor`),
          L(`低于当前审查模型 (${poolName}) 周剩余百分比时暂停自动拉起`, `Pause auto-triggers below this ${poolName} weekly remaining %`),
          [
            ['10', '10%'],
            ['15', '15%'],
            ['25', '25%'],
          ],
          String(p.opusGateMinQuotaWeeklyPct ?? 15)
        )}
        ${renderSegRow(
          'opusGateMaxAutoPerSession',
          'studio-num',
          L('单会话自动把关上限', 'Max Auto Calls / Session'),
          L('单次审查固定使用 High 档位，建议保持上限 ≤ 2 以防配额过快消耗', 'High-effort audits only; caps automatic checkpoints per conversation'),
          [
            ['1', '1'],
            ['2', '2'],
            ['3', '3'],
          ],
          String(p.opusGateMaxAutoPerSession ?? 2)
        )}
        ${renderSwitchRow(
          'opusGateCarbonFallback',
          'studio',
          L('Claude 触底自动切 Carbon', 'Auto-Fallback to Carbon'),
          L(
            '选择 Opus High 且 Claude 配额触发熔断水位时，自动切换 Gemini 4 Carbon (High) 审查（0 Claude 消耗）',
            'When Opus High hits quota floor, automatically fall back to Gemini 4 Carbon (High) with 0 Claude cost'
          ),
          Boolean(p.opusGateCarbonFallback)
        )}
      </div>

      <div class="agy-ms-sec-hdr">${esc(L('原生插件与手动触发', 'Native Plugin & Manual Trigger'))}</div>
      <div class="agy-ms-card">
        <div class="agy-ms-tools">
          <button type="button" class="agy-ms-btn" data-ms-action="sync-opus-plugin">${esc(L('同步审查插件', 'Sync Gate Plugin'))}</button>
          <button type="button" class="agy-ms-btn" data-ms-action="trigger-opus-gate">${esc(L('呼出审查菜单', 'Open Review Menu'))}</button>
        </div>
      </div>`;
}

export function renderStepStreamPreviewHtml(mode, hideThinking, L) {
  const normMode = mode === 'compact' || mode === 'verbose' ? mode : 'inline';
  const modeSub =
    normMode === 'compact'
      ? L('紧凑折叠 · 结束时收起全部过程', 'Compact · Collapses steps at turn end')
      : normMode === 'verbose'
        ? L('全量详细 · 展开全部工具明细', 'Verbose · Expands every tool detail')
        : L('保留简报 · 保留过程说明，工具单行', 'Inline Briefs · Keeps notes, 1-line tools');

  const thinkHtml =
    !hideThinking && normMode !== 'compact'
      ? `<div class="agy-ms-sp-think">${esc('Thinking · Checking auth middleware & session expiry…')}</div>`
      : '';
  const briefText = L(
    '已定位登录态过期原因并修复刷新逻辑，下面运行测试确认。',
    'Found the session expiry bug and patched refresh logic; running tests next.'
  );
  const finalText = L(
    '登录态刷新问题已修复，18 项相关测试全部通过。',
    'Session refresh is fixed and all 18 related tests pass.'
  );

  let canvasHtml = '';
  if (normMode === 'compact') {
    canvasHtml = `
      <div class="agy-ms-sp-action">
        <span>▸ ${esc(L('已工作 28s', 'Worked for 28s'))}</span>
        <span class="agy-ms-sp-folded-tag">${esc(L('已收起 1 段过程说明 · 3 项操作', 'Collapsed 1 note · 3 actions'))}</span>
      </div>
      <div class="agy-ms-sp-prose is-final">${esc(finalText)}</div>`;
  } else if (normMode === 'verbose') {
    canvasHtml = `
      <div class="agy-ms-sp-action is-open"><span>▾ ${esc(L('已工作 28s', 'Worked for 28s'))}</span></div>
      ${thinkHtml}
      <div class="agy-ms-sp-prose">${esc(briefText)}</div>
      <div class="agy-ms-sp-detail-box">
        <div class="agy-ms-sp-detail-hdr">▾ ${esc(L('已探索文件、已编辑文件、已运行命令', 'Explored files, Edited file, Ran command'))}</div>
        <div class="agy-ms-sp-detail-item"><span>read_file</span><code>src/auth/session.ts</code></div>
        <div class="agy-ms-sp-detail-item"><span>edit_file</span><code>src/auth/refresh.ts (+12 / -4)</code></div>
        <div class="agy-ms-sp-detail-item"><span>run_command</span><code>npm test → 18 passed</code></div>
      </div>
      <div class="agy-ms-sp-prose is-final">${esc(finalText)}</div>`;
  } else {
    canvasHtml = `
      ${thinkHtml}
      <div class="agy-ms-sp-prose">${esc(briefText)}</div>
      <div class="agy-ms-sp-action is-summary"><span>▸ ${esc(L('已探索文件、已编辑文件、已运行命令 · 28s', 'Explored files, Edited file, Ran command · 28s'))}</span></div>
      <div class="agy-ms-sp-prose is-final">${esc(finalText)}</div>`;
  }

  return `
      <div class="agy-ms-stream-preview" data-mode="${esc(normMode)}" data-hide-thinking="${hideThinking ? '1' : '0'}">
        <div class="agy-ms-preview-hdr">
          <span class="agy-ms-preview-cap">${esc(L('效果样例预览', 'Live Sample Preview'))}</span>
          <span class="agy-ms-preview-sub">${esc(modeSub)}</span>
        </div>
        <div class="agy-ms-sp-canvas">${canvasHtml}</div>
      </div>`;
}

export function renderL2Stream(p, base, { studioPrefs, L }) {
  const stepMode = studioPrefs.getStepStreamMode();
  const hideThinking = p.hideThinkingProse !== false;
  const collapseTools = p.collapseToolDetails !== false;
  const stepPlanDock = p.stepPlanDockEnabled !== false;
  return `
      <div class="agy-ms-card">
        ${renderSwitchRow('hideThinkingProse', 'studio', L('隐藏思考过程正文', 'Hide Thinking Prose'), L('开启时隐藏英文 Thought 正文与展开箭头，需要查看推理细节时可随时关闭', 'Hides verbose Thought bodies & chevrons; turn off to inspect reasoning'), hideThinking)}
        ${renderSwitchRow('collapseToolDetails', 'studio', L('自动收起工具细节框', 'Keep Tool Details Collapsed'), L('执行时保持工具调用组收起为单行，避免细节框自动展开遮挡对话；仍可随时点击查看，等待审批步骤不受影响', 'Prevents running tool groups from auto-expanding over the chat; click any row to inspect, while approval prompts stay open'), collapseTools)}
        ${renderSwitchRow('stepPlanDockEnabled', 'studio', L('置顶步骤计划进度栏', 'Pin Step Plan Progress Bar'), L('将当前任务的步骤计划收拢为输入框顶檐单行进度条（自动隐藏流内重复卡片，点击可展开完整清单）', 'Consolidates the active step checklist into a compact single-line drawer docked onto the composer top (hiding the duplicate inline card; click to expand)'), stepPlanDock)}
        ${renderSegRow('stepStream', 'step', L('步骤流展示模式', 'Step Stream Mode'), L('控制回合结束后过程说明与工具调用的展开方式', 'Controls how progress notes and tool calls appear after a turn finishes'), [
          ['inline', L('保留简报', 'Inline Briefs')],
          ['compact', L('紧凑折叠', 'Compact')],
          ['verbose', L('全量详细', 'Verbose')],
        ], stepMode === 'expanded' ? 'inline' : stepMode)}
        ${renderStepStreamPreviewHtml(stepMode, hideThinking, L)}
        ${renderSwitchRow('claudeUxCodeFold', 'base', L('长代码块折叠与吸顶', 'Long Code Folding (>40 lines)'), L('超过 40 行的代码块自动折叠为预览并保持语言与复制栏吸顶', 'Collapses long code blocks with sticky language & copy bar'), base.modules?.claudeUxCodeFold !== false)}
      </div>`;
}

export function renderL3AutoCompact(p, { L }) {
  const tr = p.autoCompactTriggers || { longTimer: true, modelRequest: true, highWater: false };
  return `
      <div class="agy-ms-sec-hdr">${esc(L('自动压缩策略', 'Compaction Policy'))}</div>
      <div class="agy-ms-card">
        ${renderSegRow(
          'autoCompactMode',
          'studio',
          L('工作模式', 'Execution Mode'),
          L('半自动在底栏展示一键建议胶囊；全自动在回合落定且输入框无草稿时直接静默执行 /compact', 'Semi-auto shows a one-click dock pill; Auto runs /compact silently when idle & draft-free'),
          [
            ['off', L('关闭', 'Off')],
            ['semi', L('半自动', 'Semi-auto')],
            ['auto', L('全自动', 'Auto')],
          ],
          p.autoCompactMode || 'semi'
        )}
        ${renderSegRow(
          'autoCompactThresholdPct',
          'studio-num',
          L('长等待触发上下文阈值', 'Long-Wait Context Threshold'),
          L('设了长定时器且上下文达到此百分比时触发压缩', 'Trigger compaction when context reaches this % before a long timer'),
          [
            ['40', '40%'],
            ['50', '50%'],
            ['60', '60%'],
            ['70', '70%'],
          ],
          String(p.autoCompactThresholdPct ?? 50)
        )}
        ${renderSegRow(
          'autoCompactMinWaitSec',
          'studio-num',
          L('长定时器判定阈值', 'Minimum Timer Wait'),
          L('定时器/Cron 间隔达到此时间（Prompt Cache 易过期区间）才介入', 'Minimum timer or cron interval before triggering compaction'),
          [
            ['180', '3m'],
            ['300', '5m'],
            ['600', '10m'],
            ['900', '15m'],
          ],
          String(p.autoCompactMinWaitSec ?? 300)
        )}
      </div>

      <div class="agy-ms-sec-hdr">${esc(L('触发条件', 'Triggers'))}</div>
      <div class="agy-ms-card">
        ${renderSwitchRow('longTimer', 'ac-trigger', L('长定时等待前趁热压缩', 'Before Long Timers / Crons'), L('在长等待回合结束瞬间趁 Prompt Cache 未过期执行 /compact', 'Compacts right after setting a long wait while Prompt Cache is still warm'), tr.longTimer !== false)}
        ${renderSwitchRow('modelRequest', 'ac-trigger', L('允许模型主动请求压缩', 'Agent-Requested Compaction'), L('允许模型在复杂阶段收尾时调用 auto-compact 技能排队压缩', 'Allows the agent to queue end-of-turn compaction via the auto-compact skill'), tr.modelRequest !== false)}
        ${renderSwitchRow('highWater', 'ac-trigger', L('纯高水位线自动保护', 'Pure High-Water Guard'), L('无定时器时，只要上下文超过下方高水位阈值也在回合结束后触发', 'Also triggers after any turn exceeding the high-water % below'), tr.highWater === true)}
        ${renderSegRow(
          'autoCompactHighWaterPct',
          'studio-num',
          L('高水位保护阈值', 'High-Water Threshold'),
          L('仅在开启「纯高水位线自动保护」时生效', 'Active only when Pure High-Water Guard is enabled'),
          [
            ['0', L('关闭', 'Off')],
            ['75', '75%'],
            ['80', '80%'],
            ['85', '85%'],
          ],
          String(p.autoCompactHighWaterPct ?? 0)
        )}
      </div>

      <div class="agy-ms-sec-hdr">${esc(L('原生插件与手动触发', 'Native Plugin & Manual Action'))}</div>
      <div class="agy-ms-card">
        <div class="agy-ms-tools">
          <button type="button" class="agy-ms-btn" data-ms-action="sync-auto-compact-plugin">${esc(L('同步原生插件', 'Sync Native Plugin'))}</button>
          <button type="button" class="agy-ms-btn" data-ms-action="trigger-compact-now">${esc(L('立即压缩当前会话', 'Compact Now'))}</button>
        </div>
      </div>`;
}

export function renderL2Workspace(p, base, { state, L }) {
  const aiCfg = state?.aiSuggestionsCfg;
  const aiSum = !aiCfg
    ? L('Gemini 3.8 Flash', 'Gemini 3.8 Flash')
    : !aiCfg.hasApiKey
      ? L('未配置 Key', 'No API key')
      : !aiCfg.enabled
        ? `${aiCfg.model || 'gemini-3.8-flash'} · ${L('已关闭', 'Off')}`
        : `${aiCfg.model || 'gemini-3.8-flash'} · ${L('已就绪', 'Ready')}`;
  const wfSt = state?.gitWorkflowStatus;
  const wfProtectedCnt = Array.isArray(wfSt?.projectsSummary)
    ? wfSt.projectsSummary.filter((it) => it && it.mode !== 'observe').length
    : 0;
  const wfDefMode = wfSt?.policy?.defaultMode || 'observe';
  const wfModeLbl =
    wfDefMode === 'worktree-only'
      ? L('默认工作树', 'Worktree-Only')
      : wfDefMode === 'protect-main'
        ? L('默认护主干', 'Protect Main')
        : L('默认观察', 'Observe');
  const wfSum = !wfSt
    ? L('默认观察 · 分级护栏', 'Observe · Tiered guard')
    : !wfSt.guardActive
      ? L('护栏未生效', 'Guard inactive')
      : wfProtectedCnt > 0
        ? `${wfModeLbl} · ${L(`${wfProtectedCnt} 项目受保护`, `${wfProtectedCnt} protected`)}`
        : wfModeLbl;
  return `
      <div class="agy-ms-sec-hdr">${esc(L('Overview 与底栏胶囊', 'Overview & Footer Capsules'))}</div>
      <div class="agy-ms-card">
        ${renderSwitchRow('overviewUsageEnabled', 'studio', L('Overview 用量统计卡片', 'Overview Usage Card'), L('在右侧概览中展示日 / 周 / 月 Token 与分模型用量柱状图', 'Displays daily / weekly / monthly token & model charts in Overview'), p.overviewUsageEnabled)}
        ${
          p.overviewUsageEnabled
            ? renderSegRow('overviewUsageDefaultPeriod', 'studio', L('默认统计周期', 'Default Period'), '', [
                ['day', L('日', 'Day')],
                ['week', L('周', 'Week')],
                ['month', L('月', 'Month')],
              ], p.overviewUsageDefaultPeriod)
            : ''
        }
        ${renderSwitchRow('maintenanceDigestEnabled', 'studio', L('Overview 智能维护简报', 'Overview Maintenance Digest'), L('仅在存在可归档过期对话、已合并工作树或待提炼规范时于概览展示折叠简报', 'Shows a quiet collapsible card in Overview only when stale chats, merged worktrees, or rule-distill candidates exist'), p.maintenanceDigestEnabled !== false)}
        ${renderSwitchRow('subagentFooterEnabled', 'studio', L('子代理底栏胶囊与分屏联动', 'Subagent Footer & Split-Pane'), L('在主底栏按需展示活跃子代理胶囊（完成后自动退出），并在子代理分屏底栏显示模型、上下文、速度与后台计时', 'Shows an auto-retiring subagent capsule in the main footer plus model, context, speed & task timer pills in the subagent split pane'), p.subagentFooterEnabled)}
        ${renderSwitchRow('claudeUxContextRing', 'base', L('上下文圆环与限额浮层', 'Context Ring & Quota Popover'), L('在模型胶囊旁显示实时上下文占用与账号 5h/周限额、一键压缩', 'Shows context ring beside model picker with quotas & Compact'), base.modules?.claudeUxContextRing !== false)}
        ${renderSegRow(
          'quotaDisplayMode',
          'studio',
          L('额度显示方式', 'Quota Display Mode'),
          L('控制概览面板与限额浮层中的额度百分比及进度条按「已用」还是「可用」显示', 'Show plan quota percentages and progress bars as Used (default) or Available'),
          [
            ['used', L('已用（默认）', 'Used')],
            ['remaining', L('可用（剩余）', 'Available')],
          ],
          p.quotaDisplayMode || 'used'
        )}
      </div>

      <div class="agy-ms-sec-hdr">${esc(L('侧边栏与工作区页面', 'Sidebar & Pages'))}</div>
      <div class="agy-ms-card">
        ${renderSwitchRow('claudeUxHideSidebarProjects', 'base', L('侧栏统一「最近对话」', 'Unified Sidebar Recents'), L('合并原生项目与普通对话分组，统一按最近时间混排显示', 'Replaces split Projects/Chats with a single chronological Recents list'), base.modules?.claudeUxHideSidebarProjects === true)}
        ${
          base.modules?.claudeUxHideSidebarProjects !== true
            ? `${renderSwitchRow('sidebarProjectCapEnabled', 'studio', L('侧栏项目区对话上限', 'Cap Sidebar Project Chats'), L('防止单个展开项目占满左侧栏，按公平注水算法分配展示名额并置顶保护运行/待确认对话', 'Prevents one expanded project from flooding the sidebar using fair water-filling with active/pending priority'), p.sidebarProjectCapEnabled !== false)}${
                p.sidebarProjectCapEnabled !== false
                  ? `${renderSegRow('sidebarProjectMaxPerProject', 'studio-num', L('单项目最多显示对话', 'Max Chats per Project'), '', [
                      ['3', '3'],
                      ['4', '4'],
                      ['5', '5'],
                      ['8', '8'],
                      ['0', L('不限', 'All')],
                    ], String(p.sidebarProjectMaxPerProject ?? 4))}${renderSegRow('sidebarProjectMaxTotal', 'studio-num', L('项目区总计最多显示', 'Total Project Chats Cap'), '', [
                      ['6', '6'],
                      ['8', '8'],
                      ['10', '10'],
                      ['12', '12'],
                      ['0', L('不限', 'All')],
                    ], String(p.sidebarProjectMaxTotal ?? 8))}${renderSegRow(
                      'sidebarProjectSortMode',
                      'studio',
                      L('侧栏项目排序方式', 'Sidebar Project Order'),
                      L('控制左侧栏项目列表排序，避免后台任务刷新导致项目乱跳', 'Controls sidebar project ordering to prevent jumping during background activity'),
                      [
                        ['recent', L('最近活跃', 'Recent')],
                        ['fixed', L('固定顺序', 'Fixed')],
                        ['name', L('按名称', 'Name')],
                        ['usage', L('按用量', 'Usage')],
                      ],
                      p.sidebarProjectSortMode || 'recent',
                      true
                    )}${
                      (p.sidebarProjectSortMode || 'recent') === 'recent'
                        ? renderSegRow(
                            'sidebarProjectSortCooldownSec',
                            'studio-num',
                            L('最近活跃重排冷却', 'Recent Reorder Cooldown'),
                            L('冷却期内锁定项目顺序，仅在超时、增删项目或点击手动刷新时重排', 'Locks project order during cooldown; reorders on expiry, project add/remove, or manual refresh'),
                            [
                              ['60', '1m'],
                              ['300', '5m'],
                              ['0', L('仅手动刷新', 'Manual only')],
                            ],
                            String(p.sidebarProjectSortCooldownSec ?? 300)
                          )
                        : ''
                    }`
                  : ''
              }`
            : ''
        }
        ${renderSwitchRow('claudeUxProjects', 'base', L('项目工作区 (Projects)', 'Projects Workspace'), L('启用 Claude 风格项目卡片墙、本地 AGENTS 指令与上下文文件管理', 'Enables Claude-style Projects workspace, AGENTS.md & context files'), base.modules?.claudeUxProjects !== false)}
        ${renderDrillRow('workspace-ai-suggestions', L('AI 历史对话建议', 'AI Conversation Suggestions'), L('使用 Gemini 3.8 Flash 基于最近对话推荐新会话起点并自动切换 Worktree', 'Suggests follow-up chats from recent history with cold-start context handoff'), aiSum)}
        ${renderDrillRow('workspace-git-workflow', L('Git 并行工作流 (Git Workflow)', 'Git Parallel Workflow'), L('全项目分级分支护栏、Worktree 隔离策略与拦截记录', 'Tiered branch protection, parallel worktree isolation & guard logs'), wfSum)}
        ${renderSwitchRow('claudeUxCustomizations', 'base', L('技能与自定义页优化', 'Customizations Layout & Import'), L('增强「技能与自定义」页分类标签与本地技能快捷导入', 'Adds category tabs and quick local skill import'), base.modules?.claudeUxCustomizations !== false)}
      </div>`;
}

export function renderL3AiSuggestions(state, { L }) {
  const cfg = state?.aiSuggestionsCfg || {
    enabled: true,
    autoRefresh: true,
    model: 'gemini-3.8-flash',
    baseUrl: 'https://generativelanguage.googleapis.com',
    hasApiKey: false,
    apiKeySource: 'none',
    apiKeyMask: '',
  };
  const activeModel = cfg.model || 'gemini-3.8-flash';
  const activeBase = cfg.baseUrl || 'https://generativelanguage.googleapis.com';
  const testSt = state?.aiSuggestionsTestStatus || null;
  const presets = [
    ['gemini-3.8-flash', '3.8 Flash'],
    ['gemini-2.5-flash', '2.5 Flash'],
    ['gemini-2.5-flash-lite', '2.5 Flash-Lite'],
  ];

  const keyStatusText = testSt
    ? testSt.message
    : cfg.hasApiKey
      ? `${L('当前 Key', 'Active key')}: ${cfg.apiKeyMask} (${
          cfg.apiKeySource === 'env' ? L('来自环境变量', 'from env') : L('本地已保存', 'saved locally')
        })`
      : L('未配置 API Key · 留空时项目页保持静态快捷按钮', 'No API Key configured · static quick pills stay active');
  const statusTone = testSt ? (testSt.busy ? 'muted' : testSt.ok ? 'ok' : 'err') : cfg.hasApiKey ? 'ok' : 'muted';

  return `
      <div class="agy-ms-card">
        ${renderSwitchRow('enabled', 'ai-sugg', L('启用 AI 历史对话建议', 'Enable AI Chat Suggestions'), L('在项目详情页输入框下方，基于最近 5 条对话与分支状态生成冷启动交接建议', 'Generates 3 follow-up chat pills with cold-start context handoff from recent history'), cfg.enabled !== false)}
        ${renderSwitchRow('autoRefresh', 'ai-sugg', L('指纹变化时自动后台刷新', 'Auto-Refresh on History Change'), L('仅当近期对话或 Git 分支变化且超出冷却时间时后台刷新一次，并缓存结果', 'Refreshes in background only when recent chat/git fingerprint changes beyond cooldown'), cfg.autoRefresh !== false)}
      </div>

      <div class="agy-ms-sec-hdr">${esc(L('Gemini API 凭据与模型', 'Gemini API Key & Model'))}</div>
      <div class="agy-ms-card">
        <div class="agy-ms-field">
          <div class="agy-ms-row-title">${esc(L('Gemini API Key', 'Gemini API Key'))}</div>
          <div class="agy-ms-row-desc">${esc(L('可使用 Google AI Studio 领取的 Ultra 每月赠金对应的 API Key（也可使用环境变量 GEMINI_API_KEY）', 'Works with your Google AI Studio API Key (Ultra monthly credits) or GEMINI_API_KEY env var'))}</div>
          <div class="agy-ms-input-row">
            <input type="password" class="agy-ms-input" data-ms-ai-input="apiKey" autocomplete="off" spellcheck="false" placeholder="${esc(
              cfg.hasApiKey ? `${cfg.apiKeyMask} · ${L('留空保持不变，输入新 Key 将覆盖', 'Leave blank to keep current key')}` : 'AIza...'
            )}" />
          </div>
          <div class="agy-ms-status-line" data-tone="${esc(statusTone)}">${esc(keyStatusText)}</div>
        </div>

        <div class="agy-ms-field">
          <div class="agy-ms-row-title">${esc(L('模型 ID', 'Model ID'))}</div>
          <div class="agy-ms-seg is-wrap" role="group" aria-label="${esc(L('常用模型预设', 'Model presets'))}">
            ${presets
              .map(
                ([val, lbl]) =>
                  `<button type="button" class="agy-ms-seg-btn" data-ms-ai-model-preset="${esc(val)}" aria-checked="${activeModel === val ? 'true' : 'false'}">${esc(lbl)}</button>`
              )
              .join('')}
          </div>
          <div class="agy-ms-input-row">
            <input type="text" class="agy-ms-input" data-ms-ai-input="model" value="${esc(activeModel)}" spellcheck="false" placeholder="gemini-3.8-flash" />
          </div>
        </div>

        <div class="agy-ms-field">
          <div class="agy-ms-row-title">${esc(L('API Base URL（可选代理地址）', 'API Base URL (Optional)'))}</div>
          <div class="agy-ms-input-row">
            <input type="url" class="agy-ms-input" data-ms-ai-input="baseUrl" value="${esc(activeBase)}" spellcheck="false" placeholder="https://generativelanguage.googleapis.com" />
          </div>
        </div>

        <div class="agy-ms-tools">
          <button type="button" class="agy-ms-btn" data-ms-action="ai-sugg-save">${esc(L('保存配置', 'Save'))}</button>
          <button type="button" class="agy-ms-btn" data-ms-action="ai-sugg-test">${esc(L('测试连接', 'Test Connection'))}</button>
          ${
            cfg.hasApiKey && cfg.apiKeySource === 'config'
              ? `<button type="button" class="agy-ms-btn is-danger" data-ms-action="ai-sugg-clear-key" style="margin-left:auto">${esc(L('清除 Key', 'Clear Key'))}</button>`
              : ''
          }
        </div>
      </div>

      <div class="agy-ms-note">${esc(
        L(
          '隐私与额度说明：API Key 仅保存在本地 ~/.gemini/antigravity/anti-claude/project-suggestions-config.json（0600 权限），不会出现在设置 JSON 导出中；每次建议仅发送最近 5 条对话的脱水摘要（约 800 tokens），不占用 Antigravity 桌面模型主额度。',
          'Security & quota note: Your API key stays strictly in local project-suggestions-config.json (0600) and is excluded from Settings JSON exports. Each refresh sends only a compact summary (~800 tokens) and does not consume Antigravity quota.'
        )
      )}</div>`;
}

export function renderL3GitWorkflow(state, { L }) {
  const st = state?.gitWorkflowStatus || null;
  const policy = st?.policy || {
    defaultMode: 'observe',
    blockForcePushProtected: true,
    blockPushTags: false,
    projects: {},
  };
  const projects = Array.isArray(st?.projectsSummary) ? st.projectsSummary : [];
  const stale = Array.isArray(st?.staleProjects) ? st.staleProjects : [];
  const events = Array.isArray(st?.recentEvents) ? st.recentEvents.slice(0, 5) : [];

  const healthWarnHtml =
    st && (!st.guardActive || st.hookNode?.pinned === false)
      ? `<div class="agy-ms-wf-warn" data-ms-wf-warn="true">
          <div class="agy-ms-wf-warn-txt">
            <strong>${esc(L('护栏未生效', 'Guard inactive'))}</strong>：${esc(
              !st.pluginInstalled
                ? L('原生插件 maga-git-workflow 尚未同步或文件缺失。', 'Native plugin maga-git-workflow is not synced or incomplete.')
                : !st.hookNode?.ok
                  ? L(`Hook Node 路径不可用（${st.hookNode?.nodeBin || 'node'}），升级 Node 后请重新同步。`, `Hook Node binary is unavailable (${st.hookNode?.nodeBin || 'node'}). Re-sync plugin to refresh path.`)
                  : L('hooks.json 未使用固定 Node 绝对路径，请重新同步插件。', 'hooks.json is using an unpinned node path. Re-sync plugin to pin binary.')
            )}
          </div>
          <button type="button" class="agy-ms-btn" data-ms-action="sync-git-workflow-plugin">${esc(L('重新同步', 'Re-Sync'))}</button>
        </div>`
      : '';

  const projectsHtml = projects.length
    ? projects
        .map((proj) => {
          const ctrlHtml = proj.localGuardrailActive
            ? `<span class="agy-ms-wf-lock">${esc(L('工作树 · 仓库护栏', 'Worktree · Repo Guard'))}</span>`
            : `<div class="agy-ms-seg" role="radiogroup" aria-label="${esc(proj.name)}">
                ${[
                  ['default', L('默认', 'Default')],
                  ['observe', L('观察', 'Observe')],
                  ['protect-main', L('护主干', 'Protect')],
                  ['worktree-only', L('工作树', 'Worktree')],
                ]
                  .map(([val, lbl]) => {
                    const active = val === 'default' ? !proj.overrideMode : proj.overrideMode === val;
                    return `<button type="button" class="agy-ms-seg-btn" role="radio" data-ms-wf-proj-dir="${esc(proj.dirPath)}" data-ms-wf-proj-mode="${esc(val)}" aria-checked="${active ? 'true' : 'false'}">${esc(lbl)}</button>`;
                  })
                  .join('')}
              </div>`;
          const remoteKillVal = proj.remoteKill === 'dedicated' ? 'dedicated' : 'guarded';
          const remoteKillTitle = L(
            '共享护栏：保护合租节点，拦截泛化 pkill、非临时目录 rsync --delete 及远端 git reset/clean；独占自主：仅在根目录/容器目录清空（/、~、/mnt/shared/<repo>、datasets/checkpoints、.git）、系统守护进程/广播 kill、调度器删任务与 DeleteConversation 时弹窗确认',
            'Shared Guard: protects co-tenants and gates broad pkill, non-disposable rsync --delete, and remote git reset/clean; Dedicated Autonomous: only prompts on catastrophic root/container wipes (/, ~, /mnt/shared/<repo>, datasets/checkpoints, .git), system daemon/broadcast kills, scheduler deletes, and DeleteConversation'
          );
          const remoteKillHtml = `<div class="agy-ms-wf-proj-sub" title="${esc(remoteKillTitle)}">
              <span class="agy-ms-wf-sub-lbl">${esc(L('远端安全守卫', 'Remote Safety Guard'))}</span>
              <div class="agy-ms-seg" role="radiogroup" aria-label="${esc(`${proj.name} ${L('远端安全守卫', 'Remote Safety Guard')}`)}">
                ${[
                  ['guarded', L('共享护栏', 'Shared Guard')],
                  ['dedicated', L('独占自主', 'Dedicated Autonomous')],
                ]
                  .map(([val, lbl]) => {
                    const active = remoteKillVal === val;
                    return `<button type="button" class="agy-ms-seg-btn" role="radio" data-ms-wf-proj-dir="${esc(proj.dirPath)}" data-ms-wf-proj-remote-kill="${esc(val)}" aria-checked="${active ? 'true' : 'false'}">${esc(lbl)}</button>`;
                  })
                  .join('')}
              </div>
            </div>`;
          return `<div class="agy-ms-wf-proj-row">
            <div class="agy-ms-row-text">
              <div class="agy-ms-row-title">${esc(proj.name)}</div>
              <div class="agy-ms-row-desc">${esc(proj.dirPath)}</div>
            </div>
            ${ctrlHtml}
            ${remoteKillHtml}
          </div>`;
        })
        .join('')
    : `<div class="agy-ms-row"><div class="agy-ms-row-desc">${esc(
        state?.gitWorkflowLoading
          ? L('正在扫描已授权 Git 项目…', 'Scanning registered Git projects…')
          : L('暂未检测到本地 Git 项目；任何新打开的项目均可自动受控。', 'No local Git projects detected yet.')
      )}</div></div>`;

  const staleHtml = stale.length
    ? `<div class="agy-ms-tools" style="border-top:1px solid var(--ms-border)">
        <span class="agy-ms-row-desc" style="margin-right:auto">${esc(L(`检测到 ${stale.length} 条已移动/删除项目的策略残留`, `${stale.length} stale project entries detected`))}</span>
        <button type="button" class="agy-ms-btn" data-ms-action="prune-git-workflow-stale">${esc(L('清理残留', 'Prune Stale'))}</button>
      </div>`
    : '';

  const eventsHtml = events.length
    ? events
        .map((ev) => {
          const tsLabel = ev.ts ? new Date(ev.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
          return `<div class="agy-ms-wf-event-row">
            <div class="agy-ms-wf-event-meta">
              <span class="agy-ms-wf-event-repo">${esc(ev.repoName || L('策略保护', 'Policy'))}</span>
              <span class="agy-ms-wf-event-mode">${esc(ev.mode)}</span>
              ${tsLabel ? `<span class="agy-ms-wf-event-time">${esc(tsLabel)}</span>` : ''}
            </div>
            <div class="agy-ms-wf-event-reason">${esc(ev.reason)}</div>
          </div>`;
        })
        .join('')
    : `<div class="agy-ms-row"><div class="agy-ms-row-desc">${esc(L('近期无护栏拦截记录。', 'No recent guard blocks recorded.'))}</div></div>`;

  return `
      ${healthWarnHtml}
      <div class="agy-ms-sec-hdr">${esc(L('全局默认策略与安全基线', 'Global Defaults & Safety'))}</div>
      <div class="agy-ms-card">
        ${renderSegRow(
          'defaultMode',
          'wf-global',
          L('新项目默认级别', 'Default Project Tier'),
          L('观察零打扰（仅防强制推送主干并自动追踪 Worktree）；护主干禁止直改主干；工作树锁死主目录', 'Observe (zero friction + force-push guard + auto worktree tracking); Protect Main; or strict Worktree-Only'),
          [
            ['observe', L('观察', 'Observe')],
            ['protect-main', L('护主干', 'Protect Main')],
            ['worktree-only', L('工作树', 'Worktree')],
          ],
          policy.defaultMode || 'observe',
          true
        )}
        ${renderSwitchRow('blockForcePushProtected', 'wf-global', L('禁止强制推送受保护主干', 'Block Force-Push to Protected Branches'), L('拦截对 main / master / origin/HEAD 的 --force 与 +refspec 推送', 'Blocks --force and +refspec pushes targeting main / master / origin/HEAD'), policy.blockForcePushProtected !== false)}
        ${renderSwitchRow('blockPushTags', 'wf-global', L('全局禁止 git push --tags', 'Block Bulk git push --tags'), L('默认仅建议在历史 Tag 较杂的仓库开启；单 Tag 显式推送始终放行', 'Blocks bulk --tags pushes while allowing explicit single-tag pushes'), policy.blockPushTags === true)}
      </div>

      <div class="agy-ms-sec-hdr">${esc(L('分项目隔离级别', 'Per-Project Tiers'))}</div>
      <div class="agy-ms-card">
        ${projectsHtml}
        ${staleHtml}
      </div>

      <div class="agy-ms-sec-hdr">${esc(
        L(`最近拦截记录（24h：${st?.denyCount24h || 0} 次）`, `Recent Guard Blocks (24h: ${st?.denyCount24h || 0})`)
      )}</div>
      <div class="agy-ms-card">
        ${eventsHtml}
      </div>

      <div class="agy-ms-sec-hdr">${esc(L('原生插件与工具', 'Native Plugin & CLI'))}</div>
      <div class="agy-ms-card">
        <div class="agy-ms-tools">
          <button type="button" class="agy-ms-btn" data-ms-action="sync-git-workflow-plugin">${esc(L('同步原生插件', 'Sync Native Plugin'))}</button>
        </div>
      </div>

      <div class="agy-ms-note">${esc(
        L(
          '零仓库污染：分级策略集中保存在 ~/.gemini/antigravity/anti-claude/git-workflow-policy.json，不会往项目写入配置文件；Node 仓库仅在存在 node_modules 时于未跟踪的 .git/info/exclude 中排重。本地 Hook 属于客户端防呆护栏，关键仓库仍建议同时开启远端分支保护。',
          'Zero repo pollution: policies live centrally in git-workflow-policy.json (Node repos only touch untracked .git/info/exclude when node_modules exists). Client hooks complement server-side remote branch protection.'
        )
      )}</div>`;
}

export function renderL2Appearance(p, base, { L }) {
  return `
      <div class="agy-ms-card">
        ${renderSwitchRow('i18n', 'base', L('中文界面汉化', 'Chinese UI Localization'), L('将 Antigravity 原生界面与 AGY Studio 面板切换为简体中文', 'Translates Antigravity UI & AGY Studio settings into Simplified Chinese'), Boolean(base.modules?.i18n))}
        ${renderSegRow('cjkFontScale', 'cjk', L('中文字体字高校准', 'CJK Optical Font Scale'), L('校准苹方汉字与西文的视觉高度比例（95% 为均衡默认）', 'Calibrates CJK glyph height relative to Latin characters'), [
          ['94.5', '94.5%'],
          ['95', '95%'],
          ['100', '100%'],
        ], base.cjkFontScale || '95')}
        ${renderSegRow('motionLevel', 'studio', L('交互动效强度', 'Animation & Motion'), L('控制侧栏滑入、胶囊切换与 Effort Bar 动画节奏', 'Controls panel transitions, capsules & Effort Bar animation pace'), [
          ['full', L('完整', 'Full')],
          ['reduced', L('精简', 'Reduced')],
          ['off', L('关闭', 'Off')],
        ], p.motionLevel)}
      </div>`;
}
