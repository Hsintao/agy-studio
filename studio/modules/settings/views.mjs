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

const P_AGY = ['AGY Studio 设置', 'AGY Studio'];
const P_MOD = ['模型与思考', 'Models'];
const P_AUT = ['自治档位', 'Autonomy'];
const P_WS = ['工作区与面板', 'Workspace & Panels'];

const VIEW_META = {
  l1: ['AGY Studio 设置', 'AGY Studio Settings'],
  models: ['模型与思考', 'Models & Thinking', ...P_AGY],
  'models-tiers': ['按家族默认思考档位', 'Default Tier by Family', ...P_MOD],
  'models-hidden': ['隐藏不常用模型', 'Hidden Models', ...P_MOD],
  'models-opus-gate': ['审查关卡', 'Review Gate', ...P_AUT],
  'models-theme': ['Effort Bar 与主题皮肤', 'Effort Bar & Themes', ...P_MOD],
  stream: ['对话与过程流', 'Conversation & Stream', ...P_AGY],
  'stream-auto-compact': ['智能压缩上下文', 'Auto-Compact', ...P_AUT],
  workspace: ['工作区与面板', 'Workspace & Panels', ...P_AGY],
  'workspace-ai-suggestions': ['AI 对话建议', 'AI Chat Suggestions', ...P_WS],
  'workspace-git-workflow': ['Git 并行工作流', 'Git Workflow', ...P_WS],
  remote: ['远程控制', 'Remote Control', ...P_AGY],
  appearance: ['语言与外观', 'Language & Appearance', ...P_AGY],
};

const OPT_OFF = ['off', '关闭', 'Off'];
const OPT_SEMI = ['semi', '半自动', 'Semi'];
const OPT_SEMI_AUTO = ['semi', '半自动', 'Semi-auto'];
const OPT_AUTO_FULL = ['auto', '全自动', 'Auto'];
const SHARED_3D_TAIL = [['nebula', '星云充能', 'Nebula'], ['beam', '流光边界', 'Border beam'], ['orb', '液态流珠', 'Liquid orb']];
const REVIEW_MODELS = [['carbon', 'Carbon High'], ['opus', 'Opus High'], ['codex', 'Codex']];

const dv = (cls, body, attr = '') => `<div class="agy-ms-${cls}"${attr}>${body}</div>`;
const sp = (cls, body, attr = '') => `<span class="agy-ms-${cls}"${attr}>${body}</span>`;
const bt = (cls, attr, body) => `<button type="button" class="agy-ms-${cls}"${attr ? ` ${attr}` : ''}>${body}</button>`;

const card = (body, cls = '') => dv(`card${cls ? ` ${cls}` : ''}`, body);
const sec = (hdr, body, cls = '') => `${dv('sec-hdr', esc(hdr))}${card(body, cls)}`;
const secL = (L, zh, en, body, cls = '') => sec(L(zh, en), body, cls);
const rowText = (title, desc, raw = false) =>
  dv('row-text', `${dv('row-title', esc(title))}${desc ? dv('row-desc', raw ? desc : esc(desc)) : ''}`);
const row = (body, cls = '', attr = '') => dv(`row${cls ? ` ${cls}` : ''}`, body, attr);
const stackRow = (title, desc, extra, raw = false) => row(`${rowText(title, desc, raw)}${extra}`, 'is-stack');
const descRow = (text) => row(dv('row-desc', esc(text)));
const actBtn = (action, label, cls = '', attr = '') =>
  bt(`btn${cls ? ` ${cls}` : ''}`, `data-ms-action="${action}"${attr}`, esc(label));
const tools = (body, attr = '') => dv('tools', body, attr);
const toolbar = (text, action, btn) =>
  dv('toolbar', `${sp('row-desc', esc(text), ' style="margin:0"')}${bt('link-btn', `data-ms-action="${action}"`, esc(btn))}`);
const segBtn = (attrs, label, active) =>
  bt('seg-btn', `${attrs} aria-checked="${active ? 'true' : 'false'}"`, esc(label));
const segGroup = (ariaLabel, btns, wrap = false, role = 'radiogroup') =>
  dv(`seg${wrap ? ' is-wrap' : ''}`, btns, ` role="${role}" aria-label="${esc(ariaLabel)}"`);

const pctOpts = (vals) => vals.map((v) => [v, `${v}%`]);
const valOpts = (vals) => vals.map((v) => [v, v]);
const mapOpts = (L, opts) => opts.map(([v, z, e]) => [v, e === undefined ? z : L(z, e)]);
const sw = (L, key, zt, et, zd, ed, on, kind = 'studio') => renderSwitchRow(key, kind, L(zt, et), zd ? L(zd, ed) : '', on);
const swList = (L, kind, items) => items.map(([k, zt, et, zd, ed, on]) => sw(L, k, zt, et, zd, ed, on, kind)).join('');
const seg = (L, key, zt, et, zd, ed, opts, val, kind = 'studio', wrap = false) =>
  renderSegRow(key, kind, L(zt, et), zd ? L(zd, ed) : '', mapOpts(L, opts), val, wrap);
const dr = (L, view, zt, et, zd, ed, sum) => renderDrillRow(view, L(zt, et), L(zd, ed), sum);
const optG = (L, key, zt, et, opts, val, cols, ico = false) => renderOptGroup(key, L(zt, et), mapOpts(L, opts), val, cols, ico);

export function getHostExecutorSummary(catalog, val, L) {
  if (val && val !== 0) {
    const hit = catalog.executors.find((e) => e.value === val);
    if (hit) return hit.label.replace(/^Gemini\s+\d+(?:\.\d+)?\s+/i, '');
  }
  return L('默认执行器', 'Default exec');
}

export function getViewMeta(view, L) {
  const m = VIEW_META[view] || VIEW_META.l1;
  return { title: L(m[0], m[1]), parent: m[2] ? L(m[2], m[3]) : '' };
}

export function renderSwitchRow(key, kind, title, desc, checked) {
  return row(`${rowText(title, desc)}${bt('switch', `role="switch" data-ms-kind="${kind}" data-ms-key="${esc(key)}" aria-label="${esc(title)}" aria-checked="${checked ? 'true' : 'false'}"`, '<span></span>')}`);
}

export function renderSegRow(key, kind, title, desc, options, activeVal, wrap = false) {
  const btns = options.map(([val, lbl]) => segBtn(`role="radio" data-ms-seg-kind="${kind}" data-ms-seg-key="${esc(key)}" data-ms-seg-val="${esc(val)}"`, lbl, activeVal === val)).join('');
  return row(`${rowText(title, desc)}${segGroup(title, btns, wrap)}`, wrap ? 'is-stack' : '');
}

export function renderDrillRow(targetView, title, desc, summary) {
  return bt('drill', `data-ms-nav="${esc(targetView)}"`, `${rowText(title, desc)}${sp('drill-end', `${sp('summary', esc(summary))}${SVG_CHEV_R}`)}`);
}

export function renderOptGroup(key, title, options, activeVal, cols, withOrchIcon = false) {
  const btns = options
    .map(([val, lbl]) =>
      bt(
        'opt',
        `role="radio" data-ms-seg-kind="studio" data-ms-seg-key="${esc(key)}" data-ms-seg-val="${esc(val)}" aria-checked="${activeVal === val ? 'true' : 'false'}"`,
        `${withOrchIcon && ORCH_MINI_ICONS[val] ? ORCH_MINI_ICONS[val] : ''}<span>${esc(lbl)}</span>`
      )
    )
    .join('');
  return dv('opt-group', `${dv('opt-label', esc(title))}${dv('opt-grid', btns, ` data-cols="${cols}" role="radiogroup" aria-label="${esc(title)}"`)}`, ` data-opt-group="${esc(key)}"`);
}

export function renderAutonomyProfileSection(p, { state, L }) {
  const profileState = resolveAutonomyProfileState(p);
  const activeProfile = profileState.baseProfile;
  const isCustom = profileState.isCustom;
  const advOpen = state?.autonomyAdvancedOpen === true;
  const profiles = [
    ['solo', L('Solo · 专注', 'Solo'), '', L('最小打扰，保留异常续跑与 G 换窗', 'Minimal noise · Resume & G handoff'), L('审查关 · 温和压缩', 'Review off · Semi compact')],
    ['guarded', L('Guarded · 护航', 'Guarded'), L('默认', 'Default'), L('低摩擦安全流，非阻断底栏提示', 'Low-friction guardrails · Non-blocking'), L('半自动审查 · 半自动压缩', 'Semi review · Semi compact')],
    ['fleet', L('Fleet · 舰队', 'Fleet'), '', L('多仓重度并行，非阻断复核建议与热瘦身', 'Multi-repo parallel · Review suggestions & hot compact'), L('非阻断审查 · 80% 热压缩', 'Non-blocking review · 80% compact')],
  ];
  const modeLbl = (m) => (m === 'auto' ? L('自动', 'Auto') : m === 'off' ? L('关', 'Off') : L('半自动', 'Semi'));
  const modelLbl = p.opusGateModel === 'carbon' ? 'Carbon High' : p.opusGateModel === 'codex' ? 'Codex' : 'Opus High';
  const acMin = Math.max(1, Math.round((p.autoCompactMinWaitSec ?? 300) / 60));
  const advSummary = `${L('审查', 'Review')}: ${modeLbl(p.opusGateMode)} · ${L('压缩', 'Compact')}: ${modeLbl(p.autoCompactMode)} · ${L('锁与换窗', 'Locks')}: ${p.anchorsMode === 'off' ? L('关', 'Off') : L('开', 'On')}`;

  const advBodyHtml = advOpen
    ? dv(
        'adv-body',
        [
          seg(L, 'opusGateMode', '审查关卡模式', 'Review Gate Mode', '关闭停用；半自动仅底栏轻提示；受控自动在配额健康时通过 /swarm 复核', 'Off disables; Semi shows calm dock cues; Auto triggers quota-guarded /swarm reviews', [OPT_OFF, OPT_SEMI, ['auto', '自动', 'Auto']], p.opusGateMode || 'semi'),
          seg(L, 'opusGateModel', '审查模型 (High)', 'Review Model (High)', '跨模型把关默认模型，切换档位时保留你的选择', 'Preferred reviewer model; preserved across profile switches', REVIEW_MODELS, p.opusGateModel === 'carbon' ? 'carbon' : p.opusGateModel === 'codex' ? 'codex' : 'opus'),
          dr(L, 'models-opus-gate', '审查配额熔断与触发节点', 'Review Quota Floors & Checkpoints', '配置 5h/周配额熔断水位、单会话上限与 plan/risk/debug/stop 节点', 'Fine-tune 5h/weekly quota floors, session cap & checkpoint triggers', p.opusGateModel === 'codex' ? 'Codex · External CLI' : `${modelLbl} · 5h≥${p.opusGateMinQuota5hPct ?? 20}%`),
          seg(L, 'autoCompactMode', '智能压缩模式', 'Auto-Compact Mode', '半自动在底栏建议；全自动在回合落定且无草稿时趁热执行 /compact', 'Semi suggests in dock; Auto runs /compact silently when idle & draft-free', [OPT_OFF, OPT_SEMI, OPT_AUTO_FULL], p.autoCompactMode || 'semi'),
          dr(L, 'stream-auto-compact', '压缩阈值与触发条件', 'Compaction Thresholds & Triggers', '配置长等待阈值、定时器时长、高水位保护与原生插件同步', 'Fine-tune context %, timer wait, high-water guard & plugin sync', `≥${p.autoCompactThresholdPct ?? 50}% / ${acMin}m`),
          seg(L, 'anchorsMode', '压缩代数换窗与确定性锁 (Handoff & Locks)', 'Compaction Handoff & Locks', '追踪 G 压缩代数、提供 G≥3 一键无损换窗，并守护仓库内 .agents/locks.json 与动作死循环升级', 'Tracks compaction G, 1-click milestone handoff at G>=3, .agents/locks.json guards & loop escalation', [OPT_OFF, OPT_SEMI_AUTO], p.anchorsMode || 'semi'),
          seg(L, 'fleetVerifyMode', '工作树验收与合入提醒 (Verify & Land)', 'Worktree Verify & Land Signal', '半自动在可安全合入或发现跨工作树冲突时于胶囊提示；全自动额外检查已提交未测试分支', 'Semi surfaces Ready-to-Land & Collision signals when settled; Auto also flags unverified committed branches', [OPT_OFF, OPT_SEMI, OPT_AUTO_FULL], p.fleetVerifyMode || 'semi'),
          sw(L, 'resumeBannerEnabled', '中断恢复提示 (Resume)', 'Interrupted Task Resume', '检测到对话因崩溃、超时或网络意外中断时在底栏胶囊高亮一键续跑', 'Highlights Resume in the unified dock capsule when a run terminates mid-task', p.resumeBannerEnabled !== false),
        ].join(''),
        ' data-ms-adv-body="1"'
      )
    : '';

  const cardsHtml = profiles
    .map(([id, name, tag, desc, summary]) => {
      const active = activeProfile === id;
      return bt(
        `profile-card${active ? ' is-active' : ''}`,
        `role="radio" data-ms-profile="${id}" aria-checked="${active ? 'true' : 'false'}" data-custom="${active && isCustom ? '1' : '0'}"`,
        `${sp('profile-top', `${sp('profile-name-wrap', `${sp('profile-ico', getAutonomyIconSvgHtml(id, { size: 13.5, className: 'agy-ms-profile-svg' }), ' aria-hidden="true"')}${sp('profile-name', esc(name))}`)}${tag ? sp('profile-tag', esc(tag)) : ''}`)}${sp('profile-desc', esc(desc))}${sp('profile-summary', esc(summary))}`
      );
    })
    .join('');

  const customHdr = isCustom
    ? sp('prof-custom-wrap', `${sp('prof-custom-badge', esc(L('自定义覆盖', 'Custom')), ' data-ms-profile-custom="1"')}${bt('link-btn', 'data-ms-action="reset-autonomy-profile"', esc(L('还原预设', 'Reset')))}`)
    : '';

  return `${dv('sec-hdr agy-ms-sec-hdr-row', `<span>${esc(L('自治档位', 'Autonomy Profile'))}</span>${customHdr}`)}${card(
    `${dv('profile-grid', cardsHtml, ` role="radiogroup" aria-label="${esc(L('自治档位预设', 'Autonomy Profile Presets'))}"`)}${dv('adv-wrap', `${bt('adv-toggle', `data-ms-action="toggle-autonomy-advanced" aria-expanded="${advOpen ? 'true' : 'false'}"`, `${sp('adv-left', `${sp('adv-chev', advOpen ? '▾' : '▸', ' aria-hidden="true"')}${sp('adv-title', esc(L('高级自治覆盖', 'Advanced Overrides')))}${isCustom ? sp('adv-dot', '', ` title="${esc(L('已修改档位默认值', 'Customized from preset'))}"`) : ''}`)}${sp('adv-sum', esc(advSummary))}`)}${advBodyHtml}`, ` data-open="${advOpen ? '1' : '0'}"`)}`,
    'agy-ms-profile-shell'
  )}`;
}

export function renderL1(p, base, catalog, { studioPrefs, state, L }) {
  const execVal = studioPrefs.getHostPref('orchestratorExecutorModel');
  const hiddenCount = p.customizeModelList ? p.hiddenModels.length : 0;
  const modelsSummary = `${getHostExecutorSummary(catalog, execVal, L)}${hiddenCount > 0 ? ` · ${L(`隐藏 ${hiddenCount}`, `${hiddenCount} hidden`)}` : ''}`;
  const stepMode = studioPrefs.getStepStreamMode();
  const stepLabels = { inline: L('保留简报', 'Inline Briefs'), expanded: L('保留简报', 'Inline Briefs'), compact: L('紧凑折叠', 'Compact'), verbose: L('全量详细', 'Verbose') };
  const streamSummary = `${p.hideThinkingProse ? L('隐藏思考正文', 'Thought hidden') : L('显示思考正文', 'Thought shown')} · ${stepLabels[stepMode] || stepLabels.inline}`;
  const wsSummary = `${p.overviewUsageEnabled ? L('用量开', 'Usage on') : L('用量关', 'Usage off')} · ${
    base.modules?.claudeUxHideSidebarProjects === true
      ? L('最近对话', 'Recents')
      : p.sidebarProjectCapEnabled !== false
        ? L(`上限 ${p.sidebarProjectMaxPerProject || '∞'}/${p.sidebarProjectMaxTotal || '∞'}`, `Cap ${p.sidebarProjectMaxPerProject || '∞'}/${p.sidebarProjectMaxTotal || '∞'}`)
        : L('原生分组', 'Native')
  }`;
  const motionLabels = { full: L('完整', 'Full'), reduced: L('精简', 'Reduced'), off: L('关闭', 'Off') };
  const appSummary = `${base.modules?.i18n ? '中文' : 'EN'} · ${base.cjkFontScale || '95'}% · ${motionLabels[p.motionLevel] || 'Full'}`;
  const cats = [
    ['models', L('模型与思考', 'Models & Thinking'), L('胶囊显示、家族档位、隐藏模型、主题与执行器', 'Capsule UI, family tiers, hidden list, themes & executor'), modelsSummary],
    ['stream', L('对话与过程流', 'Conversation & Stream'), L('思考正文、工具细节收起、置顶步骤计划与代码折叠', 'Thinking prose, tool collapse, pinned step plan & code folding'), streamSummary],
    ['workspace', L('工作区与面板', 'Workspace & Panels'), L('用量统计、子代理胶囊、侧栏与项目增强', 'Usage card, subagents, sidebar & Projects'), wsSummary],
    ['remote', L('远程控制', 'Remote Control'), L('本机网关开关、Cloudflare 域通道、扫码配对与设备吊销', 'Gateway switch, Cloudflare tunnel, QR pairing & devices'), getRemoteL1Summary(state, L)],
    ['appearance', L('语言与外观', 'Language & Appearance'), L('界面语言、中文字体字高与动效强度', 'UI language, CJK optical scale & motion'), appSummary],
  ];
  const catsHtml = cats
    .map(([id, title, desc, sum]) =>
      bt('cat', `data-ms-nav="${id}"`, `${sp('cat-main', `${sp('cat-ico', CAT_ICONS[id] || '')}${sp('row-text', `${sp('row-title', esc(title), ' style="display:block"')}${sp('row-desc', esc(desc), ' style="display:block"')}`)}`)}${sp('drill-end', `${sp('summary', esc(sum))}${SVG_CHEV_R}`)}`)
    )
    .join('');
  const resetConfirm = state.resetArmed
    ? dv('reset-confirm', `<span>${esc(L('确认将 AGY Studio、外观与默认模型恢复为出厂推荐设置？', 'Reset all AGY Studio, layout & host model preferences to defaults?'))}</span><span style="display:inline-flex;gap:6px;flex-shrink:0">${actBtn('reset-cancel', L('取消', 'Cancel'))}${actBtn('reset-confirm', L('确认重置', 'Confirm Reset'), 'is-danger-solid')}</span>`)
    : '';
  const ver = state?.updateVersionInfo?.local?.version;
  return `${renderAutonomyProfileSection(p, { state, L })}${secL(L, '功能模块', 'Modules', catsHtml)}${secL(
    L,
    '配置管理',
    'Configuration',
    tools(`${actBtn('export', L('导出配置', 'Export JSON'))}${actBtn('import', L('导入配置', 'Import JSON'))}${actBtn('reset-arm', L('恢复默认', 'Reset Defaults'), 'is-danger', ' style="margin-left:auto"')}<input type="file" data-ms-file-input accept="application/json,.json" hidden />${resetConfirm}`)
  )}${renderUpdateCard(state, L)}${dv('foot-meta', `<span>AGY Studio${ver && ver !== '0.0.0' ? ` v${esc(ver)}` : ' · agy-studio'}</span><span>${esc(L('改动即时生效并自动保存', 'Instant & persistent'))}</span>`)}`;
}

export function renderL2Models(p, catalog, { studioPrefs, state, L, renderCapsulePreviewHtml }) {
  const hostStoreReady = Boolean(studioPrefs.discoverHostPrefStore());
  const execVal = studioPrefs.getHostPref('orchestratorExecutorModel') ?? 0;
  const execOpts = [{ value: 0, label: L('跟随系统默认', 'System Default') }, ...catalog.executors];
  if (execVal && !execOpts.some((o) => o.value === execVal)) execOpts.push({ value: execVal, label: `${L('模型', 'Model')} #${execVal}` });

  const tierCount = Object.keys(p.defaultTierByFamily || {}).length;
  const hiddenSum = p.customizeModelList ? L(`隐藏 ${p.hiddenModels.length} 项`, `${p.hiddenModels.length} hidden`) : L('全部显示', 'All shown');
  const capsuleTabHtml = swList(L, 'studio', [
    ['showEffortBar', '显示思考强度条 (Effort Bar)', 'Show Effort Slider Bar', '打开模型菜单时显示顶部连续思考强度滑块与 Orchestrator 开关', 'Displays the interactive effort slider & Orchestrator toggle', p.showEffortBar],
    ['showModelDots', '显示模型品牌色点', 'Show Model Accent Dots', '在底栏胶囊与菜单行前显示模型品牌识别圆点', 'Shows brand-colored accent dot beside model names', p.showModelDots],
    ['hideModelTags', '隐藏角标标签 (New / Leaving Soon)', 'Hide Model Badges', '精简模型菜单中的辅助营销/下线角标', 'Hides New / Leaving Soon tag pills in model menu', p.hideModelTags],
    ['hideDefaultEffort', '精简默认档位辅助文字', 'Hide Default Effort Sub-labels', '保持菜单行干净，仅在需要时展示次级档位文本', 'Keeps menu rows clean without extra effort tag pills', p.hideDefaultEffort],
  ]);

  const showGemini = p.effortTheme === 'auto' || p.effortTheme === 'gemini';
  const showClaude = p.effortTheme === 'auto' || p.effortTheme === 'claude';
  const sliderTabHtml = [
    optG(L, 'effortTheme', '样式模式', 'Theme Mode', [['auto', '跟随模型', 'Follow'], ['gemini', 'Gemini'], ['claude', 'Claude'], ['codex', 'Codex']], p.effortTheme, 4),
    showGemini ? optG(L, 'geminiTheme', 'Gemini 主题', 'Gemini Theme', [['physical', '物理本征', 'Physical'], ['ribbon', '丝滑光带', 'Ribbon'], ['nebula', '星云粒子', 'Nebula']], p.geminiTheme, 3) : '',
    showClaude ? optG(L, 'claudeTheme', 'Claude 主题', 'Claude Theme', [['matrix', '像素矩阵', 'Matrix'], ['bars', '诗行织纹', 'Verse weave'], ['spark', '星芒散落', 'Starburst']], p.claudeTheme, 3) : '',
    p.effortTheme === 'codex' ? optG(L, 'codexTheme', 'Codex 主题', 'Codex Theme', SHARED_3D_TAIL, p.codexTheme, 3) : '',
    optG(L, 'effortTicks', '已到达档位刻度点', 'Reached Tier Marks', [['highlight', '亮白显示', 'Bright'], ['dim', '全部同色', 'Dim'], ['hidden', '隐藏', 'Hidden']], p.effortTicks, 3),
  ].join('');

  const orchTabHtml = [
    optG(L, 'orchestratorMode', '动效模式', 'Effect Mode', [['follow', '跟随主题', 'Follow theme'], ['dock', '指挥舱', 'Command dock'], ['custom3d', '指定样式', 'Custom']], p.orchestratorMode, 3),
    p.orchestratorMode === 'custom3d'
      ? optG(L, 'orchestrator3dStyle', '指定样式', 'Custom Style', [['chamber', '磁约束腔', 'Chamber'], ['helix', '螺旋星流', 'Helix'], ['orbital', '双核星轨', 'Orbital'], ['c-matrix', '曲面点阵', 'Matrix 3D'], ['c-louver', '动态光栅', 'Louver'], ['c-spark', '✦ 星花轨', '✦ Spark'], ...SHARED_3D_TAIL], p.orchestrator3dStyle, 3)
      : '',
    optG(L, 'orchestratorIcon', 'Orchestrator 图标', 'Orchestrator Icon', [['prism', '棱镜分流', 'Prism'], ['gravity', '引力核心', 'Gravity'], ['semicircle', '扇形声部', 'Fan'], ['none', '无', 'None']], p.orchestratorIcon, 2, true),
  ].join('');

  const activeTabHtml = state.fxStudioTab === 'slider' ? sliderTabHtml : state.fxStudioTab === 'orch' ? orchTabHtml : capsuleTabHtml;
  const tabBtn = (id, label) => bt('tab', `role="tab" data-ms-studio-tab="${id}" aria-selected="${state.fxStudioTab === id ? 'true' : 'false'}"`, label);
  const execSelect = `<select class="agy-ms-select" data-ms-host="orchestratorExecutorModel" ${!hostStoreReady ? 'disabled' : ''}>${execOpts.map((o) => `<option value="${o.value}" ${Number(execVal) === Number(o.value) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;

  return `${secL(
    L,
    '胶囊与视觉主题',
    'Capsule & Visual Themes',
    `${renderCapsulePreviewHtml(p)}${dv('card-tabs', dv('tabs is-3', `${tabBtn('capsule', esc(L('胶囊显示', 'Capsule')))}${tabBtn('slider', esc(L('滑条样式', 'Slider')))}${tabBtn('orch', 'Orchestrator')}`, ` role="tablist" aria-label="${esc(L('胶囊与主题配置分页', 'Capsule & theme tabs'))}"`))}${activeTabHtml}`
  )}${secL(
    L,
    '档位与模型列表',
    'Tiers & Model List',
    `${dr(L, 'models-tiers', '按模型家族默认思考档位', 'Default Tier by Model Family', '在模型菜单切换不同家族时默认选中的思考强度', 'Initial effort tier when picking a model family', L(`已设 ${tierCount} 项`, `${tierCount} set`))}${dr(L, 'models-hidden', '隐藏不常用模型', 'Hide Unused Models', '动态勾选账号模型即可在底部选择器中隐藏', 'Hide rarely used models from the bottom picker', hiddenSum)}`
  )}${secL(
    L,
    'Orchestrator 执行器（重启持久保留）',
    'Orchestrator Executor (Persistent)',
    stackRow(L('Orchestrator 执行器模型', 'Orchestrator Executor Model'), L('开启 Orchestrator 开关后，负责执行搜索、编辑、构建与验证步骤的轻量模型', 'Faster model handling routine execution steps when Orchestrator is enabled'), execSelect)
  )}`;
}

export function renderL3ModelTiers(p, catalog, { L }) {
  const multiFamilies = catalog.families.filter((f) => f.isMultiTier);
  const tierMap = p.defaultTierByFamily || {};
  if (!multiFamilies.length) {
    return card(descRow(L('当前页面暂无模型列表信息，请先打开任意对话视图后再试。', 'No model catalog cached yet. Open any conversation view once to load your account models.')));
  }
  const rows = multiFamilies
    .map((fam) => {
      const seenTiers = new Set(fam.items.map((i) => i.tier).filter(Boolean));
      const tiers = TIER_ORDER.filter((t) => seenTiers.has(t));
      const curTier =
        (typeof tierMap[fam.name] === 'string' && seenTiers.has(tierMap[fam.name].toLowerCase()) ? tierMap[fam.name].toLowerCase() : '') ||
        (/\bneon\b/i.test(fam.name) && seenTiers.has('high') ? 'high' : seenTiers.has('medium') ? 'medium' : tiers[0]);
      return renderSegRow(fam.name, 'tier', fam.name, '', tiers.map((t) => [t, TIER_NAMES[t] || t]), curTier, true);
    })
    .join('');
  return card(`${toolbar(L('点击模型家族行时的默认档位', 'Default tier when clicking a family row'), 'reset-tiers', L('恢复推荐', 'Reset'))}${rows}`);
}

export function renderL3HiddenModels(p, catalog, { L }) {
  const hiddenSet = new Set(p.hiddenModels || []);
  const allFamilies = catalog.families || [];
  const listHtml = allFamilies.length
    ? allFamilies
        .map((fam) => {
          const key = fam.displayName;
          const isHidden = hiddenSet.has(key);
          return bt('model-item', `data-ms-hide-model="${esc(key)}" aria-pressed="${isHidden ? 'true' : 'false'}"`, `<span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(key)}</span>${sp('model-badge', esc(isHidden ? L('已隐藏', 'Hidden') : L('显示中', 'Visible')))}`);
        })
        .join('')
    : descRow(L('暂无模型目录缓存，请先打开任意对话视图。', 'No model list cached yet. Open any conversation view first.'));
  return `${card(sw(L, 'customizeModelList', '启用隐藏模型过滤', 'Enable Model Hiding', '关闭后暂时展示全部模型，保留以下勾选记录', 'Temporarily show all models while preserving selections', p.customizeModelList))}${card(`${toolbar(L(`已隐藏 ${hiddenSet.size} / ${allFamilies.length}`, `Hidden ${hiddenSet.size} / ${allFamilies.length}`), 'show-all-models', L('全部显示', 'Show All'))}${listHtml}`)}`;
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
    if (oq?.available) {
      const pct = (b) => (b && Number.isFinite(b.remainingPct) ? `${Math.round(b.remainingPct)}%` : '—');
      const plan = oq.planType ? ` (${oq.planType})` : '';
      summaryLine = `${cliPart} · ${L(`官方配额${plan}: 5h 剩 ${pct(oq.primary)} · 7d 剩 ${pct(oq.secondary)}`, `Official${plan}: 5h ${pct(oq.primary)} · 7d ${pct(oq.secondary)} left`)}`;
    } else {
      const runs7d = Number(tel.last7dRuns ?? tel.totalRuns ?? 0);
      const usd7d = Number(tel.last7dEstimatedUsd || 0).toFixed(2);
      summaryLine = `${cliPart} · ${L(`7d: ${runs7d} 次 · ~$${usd7d}`, `7d: ${runs7d} runs · ~$${usd7d}`)}`;
    }
  }
  return row(
    `${rowText(L('Codex CLI 状态与配额', 'Codex CLI Status & Quota'), summaryLine)}${sp('remote-dev-actions', `${sp('remote-pill', `${sp('remote-dot', '')}${esc(badgeText)}`, ` data-tone="${esc(badgeTone)}"`)}${bt('btn', `data-ms-codex-refresh="1"${loading ? ' disabled' : ''}`, esc(loading ? L('刷新中', 'Checking') : L('刷新', 'Refresh')))}`)}`,
    '',
    ' data-ms-codex-status="1"'
  );
}

export function renderL3OpusGate(p, { state, L, activeRepoPath } = {}) {
  const cp = p.opusGateCheckpoints || { plan: true, risk: true, debug: true, stop: true };
  const selectedModel = p.opusGateModel === 'carbon' ? 'carbon' : p.opusGateModel === 'codex' ? 'codex' : 'opus';
  const poolName = selectedModel === 'carbon' ? 'Gemini' : selectedModel === 'codex' ? 'Codex CLI' : 'Claude';
  const relayRepos = Array.isArray(p.codexRelayAllowedRepos) ? p.codexRelayAllowedRepos : [];
  const currentRepo = normalizeRepoAllowlistPath(typeof activeRepoPath === 'string' ? activeRepoPath : resolveActiveWorkspacePath());
  const isCurrentAllowed = Boolean(currentRepo && relayRepos.some((repo) => isSameRepoAllowlistPath(repo, currentRepo)));
  const relaySummary = relayRepos.length
    ? relayRepos.map((repo) => `<code>${esc(repo)}</code> ${bt('link-btn', `data-ms-codex-remove-repo="${esc(repo)}" aria-label="${esc(L(`移除 ${repo}`, `Remove ${repo}`))}"`, '×')}`).join(' · ')
    : esc(L('未配置（使用官方 OpenAI 时无需配置）', 'None configured (not required for official OpenAI endpoints)'));
  const relayControlHtml = dv(
    'input-row',
    currentRepo
      ? `${actBtn('codex-toggle-current-repo', isCurrentAllowed ? L('移除当前仓库', 'Remove Current Repo') : L('授权当前仓库', 'Allow Current Repo'), isCurrentAllowed ? 'is-danger' : '', ` data-ms-repo="${esc(currentRepo)}"`)}${sp('row-desc', esc(currentRepo))}`
      : `<input type="text" class="agy-ms-input" data-ms-codex-repo-input="1" spellcheck="false" placeholder="${esc(L('输入仓库绝对路径，如 /path/to/repo', 'Absolute repo path, e.g. /path/to/repo'))}" />${actBtn('codex-add-repo', L('添加', 'Add'))}`
  );

  return `${secL(
    L,
    '协同策略',
    'Orchestration Policy',
    `${seg(L, 'opusGateMode', '工作模式', 'Gate Mode', '半自动零阻断，仅在底栏亮起按需审查胶囊；受控自动在配额健康时对复杂方案及收尾节点通过 /swarm 自动派发只读审查，并在活跃仓库生效（除非仓库治理显式设为关闭或由用户锁定）', 'Semi-auto is non-blocking (dock pill only); Auto runs quota-guarded /swarm reviews on complex plans & checkpoints across active repos unless disabled or user-pinned in project governance', [OPT_OFF, OPT_SEMI_AUTO, ['auto', '受控自动', 'Auto']], p.opusGateMode || 'semi')}${seg(L, 'opusGateModel', '审查模型 (锁定 High)', 'Review Model (High)', '选择关键节点把关模型（Carbon / Opus 固定 High 并受配额熔断；Codex 调用外部 Codex CLI 只读审查）', 'Choose checkpoint reviewer (Carbon / Opus use High + quota breaker; Codex dispatches read-only external Codex CLI)', REVIEW_MODELS, selectedModel)}`
  )}${secL(
    L,
    'Codex CLI 插件 (Opt-in)',
    'Codex CLI Plugin (Opt-in)',
    `${swList(L, 'studio', [
      ['codexPluginEnabled', '启用 maga-codex 只读审查插件', 'Enable maga-codex Review Plugin', '默认关闭（Opt-in）。启用后注册只读 MCP 工具 codex_review，复用本机 ~/.codex/ 登录态，绝不复制 auth.json', 'Off by default (opt-in). Syncs read-only codex_review MCP tool reusing local ~/.codex/ auth without copying secrets', Boolean(p.codexPluginEnabled)],
      ['codexExecEnabled', '启用 codex_exec 工作树隔离执行 (Phase 2)', 'Enable codex_exec Worktree Execution (Phase 2)', '默认关闭。需同时开启上方插件；仅在独立 Git worktree 非受保护分支内以 --sandbox workspace-write 执行并自动做范围审计', 'Off by default. Requires plugin enabled; runs only inside linked non-protected Git worktrees under --sandbox workspace-write with diff scope audit', Boolean(p.codexExecEnabled)],
    ])}${renderCodexStatusRow(state, L)}${stackRow(L('第三方中转站授权仓库白名单 (codexRelayAllowedRepos)', 'Third-Party Relay Repo Allowlist (codexRelayAllowedRepos)'), relaySummary, relayControlHtml, true)}`
  )}${secL(
    L,
    '关键把关节点',
    'Checkpoint Triggers',
    swList(L, 'opus-cp', [
      ['plan', '方案定型门禁', 'Plan Gate', '复杂改造前由审查模型评审架构与边界', 'Review architecture & invariants before large edits', cp.plan !== false],
      ['risk', '高风险改动审计', 'Risk Diff Gate', '触及核心调度器、Daemon、构建或安全路径时审计', 'Audit edits touching kernel, daemon, build, or security paths', cp.risk !== false],
      ['debug', '连续报错升级排障', 'Debug Escalation', '命令连续失败 2 次以上时调度审查模型定位根因', 'Escalate to reviewer after >=2 consecutive command errors', cp.debug !== false],
      ['stop', '收尾 / 发布前终审', 'Pre-Stop Final Audit', '改动规模较大且准备结束前做只读 P0/P1/P2 终审', 'Read-only final audit on substantial diffs before stopping', cp.stop !== false],
    ])
  )}${secL(
    L,
    '配额熔断与限流',
    'Quota Circuit Breaker',
    `${selectedModel === 'codex' ? descRow(L('当前已选择 Codex：外部 Codex CLI 池独立计费，不消耗 Claude / Gemini 配额（以下水位仅在切回 Carbon / Opus 时生效）。', 'Codex selected: runs on your external Codex CLI pool with 0 Claude / Gemini quota cost (floors below apply only to Carbon / Opus).')) : ''}${seg(L, 'opusGateMinQuota5hPct', `${poolName} 5h 熔断水位`, `${poolName} 5h Floor`, `低于当前审查模型 (${poolName}) 5h 剩余百分比时暂停自动拉起，仅保留手动入口`, `Pause auto-triggers below this ${poolName} 5h remaining %`, pctOpts(['10', '20', '30', '40']), String(p.opusGateMinQuota5hPct ?? 20), 'studio-num')}${seg(L, 'opusGateMinQuotaWeeklyPct', `${poolName} 周配额熔断水位`, `${poolName} Weekly Floor`, `低于当前审查模型 (${poolName}) 周剩余百分比时暂停自动拉起`, `Pause auto-triggers below this ${poolName} weekly remaining %`, pctOpts(['10', '15', '25']), String(p.opusGateMinQuotaWeeklyPct ?? 15), 'studio-num')}${seg(L, 'opusGateMaxAutoPerSession', '单会话自动把关上限', 'Max Auto Calls / Session', '单次审查固定使用 High 档位，建议保持上限 ≤ 2 以防配额过快消耗', 'High-effort audits only; caps automatic checkpoints per conversation', valOpts(['1', '2', '3']), String(p.opusGateMaxAutoPerSession ?? 2), 'studio-num')}${sw(L, 'opusGateCarbonFallback', 'Claude 触底自动切 Carbon', 'Auto-Fallback to Carbon', '选择 Opus High 且 Claude 配额触发熔断水位时，自动切换 Gemini 4 Carbon (High) 审查（0 Claude 消耗）', 'When Opus High hits quota floor, automatically fall back to Gemini 4 Carbon (High) with 0 Claude cost', Boolean(p.opusGateCarbonFallback))}`
  )}${secL(L, '原生插件与手动触发', 'Native Plugin & Manual Trigger', tools(`${actBtn('sync-opus-plugin', L('同步审查插件', 'Sync Gate Plugin'))}${actBtn('trigger-opus-gate', L('呼出审查菜单', 'Open Review Menu'))}`))}`;
}

export function renderStepStreamPreviewHtml(mode, hideThinking, L) {
  const normMode = mode === 'compact' || mode === 'verbose' ? mode : 'inline';
  const modeSub =
    normMode === 'compact'
      ? L('紧凑折叠 · 结束时收起全部过程', 'Compact · Collapses steps at turn end')
      : normMode === 'verbose'
        ? L('全量详细 · 展开全部工具明细', 'Verbose · Expands every tool detail')
        : L('保留简报 · 保留过程说明，工具单行', 'Inline Briefs · Keeps notes, 1-line tools');
  const thinkHtml = !hideThinking && normMode !== 'compact' ? dv('sp-think', esc('Thinking · Checking auth middleware & session expiry…')) : '';
  const briefHtml = dv('sp-prose', esc(L('已定位登录态过期原因并修复刷新逻辑，下面运行测试确认。', 'Found the session expiry bug and patched refresh logic; running tests next.')));
  const finalHtml = dv('sp-prose is-final', esc(L('登录态刷新问题已修复，18 项相关测试全部通过。', 'Session refresh is fixed and all 18 related tests pass.')));
  const detailItem = (fn, arg) => dv('sp-detail-item', `<span>${fn}</span><code>${arg}</code>`);
  const workedTxt = L('已工作 28s', 'Worked for 28s');

  const canvasHtml =
    normMode === 'compact'
      ? `${dv('sp-action', `<span>▸ ${esc(workedTxt)}</span>${sp('sp-folded-tag', esc(L('已收起 1 段过程说明 · 3 项操作', 'Collapsed 1 note · 3 actions')))}`)}${finalHtml}`
      : normMode === 'verbose'
        ? `${dv('sp-action is-open', `<span>▾ ${esc(workedTxt)}</span>`)}${thinkHtml}${briefHtml}${dv('sp-detail-box', `${dv('sp-detail-hdr', `▾ ${esc(L('已探索文件、已编辑文件、已运行命令', 'Explored files, Edited file, Ran command'))}`)}${detailItem('read_file', 'src/auth/session.ts')}${detailItem('edit_file', 'src/auth/refresh.ts (+12 / -4)')}${detailItem('run_command', 'npm test → 18 passed')}`)}${finalHtml}`
        : `${thinkHtml}${briefHtml}${dv('sp-action is-summary', `<span>▸ ${esc(L('已探索文件、已编辑文件、已运行命令 · 28s', 'Explored files, Edited file, Ran command · 28s'))}</span>`)}${finalHtml}`;
  return dv('stream-preview', `${dv('preview-hdr', `${sp('preview-cap', esc(L('效果样例预览', 'Live Sample Preview')))}${sp('preview-sub', esc(modeSub))}`)}${dv('sp-canvas', canvasHtml)}`, ` data-mode="${esc(normMode)}" data-hide-thinking="${hideThinking ? '1' : '0'}"`);
}

export function renderL2Stream(p, base, { studioPrefs, L }) {
  const stepMode = studioPrefs.getStepStreamMode();
  const hideThinking = p.hideThinkingProse !== false;
  return card(
    `${swList(L, 'studio', [
      ['hideThinkingProse', '隐藏思考过程正文', 'Hide Thinking Prose', '开启时隐藏英文 Thought 正文与展开箭头，需要查看推理细节时可随时关闭', 'Hides verbose Thought bodies & chevrons; turn off to inspect reasoning', hideThinking],
      ['collapseToolDetails', '自动收起工具细节框', 'Keep Tool Details Collapsed', '执行时保持工具调用组收起为单行，避免细节框自动展开遮挡对话；仍可随时点击查看，等待审批步骤不受影响', 'Prevents running tool groups from auto-expanding over the chat; click any row to inspect, while approval prompts stay open', p.collapseToolDetails !== false],
      ['stepPlanDockEnabled', '置顶步骤计划进度栏', 'Pin Step Plan Progress Bar', '将当前任务的步骤计划收拢为输入框顶檐单行进度条（自动隐藏流内重复卡片，点击可展开完整清单）', 'Consolidates the active step checklist into a compact single-line drawer docked onto the composer top (hiding the duplicate inline card; click to expand)', p.stepPlanDockEnabled !== false],
    ])}${seg(L, 'stepStream', '步骤流展示模式', 'Step Stream Mode', '控制回合结束后过程说明与工具调用的展开方式', 'Controls how progress notes and tool calls appear after a turn finishes', [['inline', '保留简报', 'Inline Briefs'], ['compact', '紧凑折叠', 'Compact'], ['verbose', '全量详细', 'Verbose']], stepMode === 'expanded' ? 'inline' : stepMode, 'step')}${renderStepStreamPreviewHtml(stepMode, hideThinking, L)}${sw(L, 'claudeUxCodeFold', '长代码块折叠与吸顶', 'Long Code Folding (>40 lines)', '超过 40 行的代码块自动折叠为预览并保持语言与复制栏吸顶', 'Collapses long code blocks with sticky language & copy bar', base.modules?.claudeUxCodeFold !== false, 'base')}`
  );
}

export function renderL3AutoCompact(p, { L }) {
  const tr = p.autoCompactTriggers || { longTimer: true, modelRequest: true, highWater: false };
  return `${secL(
    L,
    '自动压缩策略',
    'Compaction Policy',
    `${seg(L, 'autoCompactMode', '工作模式', 'Execution Mode', '半自动在底栏展示一键建议胶囊；全自动在回合落定且输入框无草稿时直接静默执行 /compact', 'Semi-auto shows a one-click dock pill; Auto runs /compact silently when idle & draft-free', [OPT_OFF, OPT_SEMI_AUTO, OPT_AUTO_FULL], p.autoCompactMode || 'semi')}${seg(L, 'autoCompactThresholdPct', '长等待触发上下文阈值', 'Long-Wait Context Threshold', '设了长定时器且上下文达到此百分比时触发压缩', 'Trigger compaction when context reaches this % before a long timer', pctOpts(['40', '50', '60', '70']), String(p.autoCompactThresholdPct ?? 50), 'studio-num')}${seg(L, 'autoCompactMinWaitSec', '长定时器判定阈值', 'Minimum Timer Wait', '定时器/Cron 间隔达到此时间（Prompt Cache 易过期区间）才介入', 'Minimum timer or cron interval before triggering compaction', [['180', '3m'], ['300', '5m'], ['600', '10m'], ['900', '15m']], String(p.autoCompactMinWaitSec ?? 300), 'studio-num')}`
  )}${secL(
    L,
    '触发条件',
    'Triggers',
    `${swList(L, 'ac-trigger', [
      ['longTimer', '长定时等待前趁热压缩', 'Before Long Timers / Crons', '在长等待回合结束瞬间趁 Prompt Cache 未过期执行 /compact', 'Compacts right after setting a long wait while Prompt Cache is still warm', tr.longTimer !== false],
      ['modelRequest', '允许模型主动请求压缩', 'Agent-Requested Compaction', '允许模型在复杂阶段收尾时调用 auto-compact 技能排队压缩', 'Allows the agent to queue end-of-turn compaction via the auto-compact skill', tr.modelRequest !== false],
      ['highWater', '纯高水位线自动保护', 'Pure High-Water Guard', '无定时器时，只要上下文超过下方高水位阈值也在回合结束后触发', 'Also triggers after any turn exceeding the high-water % below', tr.highWater === true],
    ])}${seg(L, 'autoCompactHighWaterPct', '高水位保护阈值', 'High-Water Threshold', '仅在开启「纯高水位线自动保护」时生效', 'Active only when Pure High-Water Guard is enabled', [['0', '关闭', 'Off'], ...pctOpts(['75', '80', '85'])], String(p.autoCompactHighWaterPct ?? 0), 'studio-num')}`
  )}${secL(L, '原生插件与手动触发', 'Native Plugin & Manual Action', tools(`${actBtn('sync-auto-compact-plugin', L('同步原生插件', 'Sync Native Plugin'))}${actBtn('trigger-compact-now', L('立即压缩当前会话', 'Compact Now'))}`))}`;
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
  const wfProtectedCnt = Array.isArray(wfSt?.projectsSummary) ? wfSt.projectsSummary.filter((it) => it && it.mode !== 'observe').length : 0;
  const wfDefMode = wfSt?.policy?.defaultMode || 'observe';
  const wfModeLbl = wfDefMode === 'worktree-only' ? L('默认工作树', 'Worktree-Only') : wfDefMode === 'protect-main' ? L('默认护主干', 'Protect Main') : L('默认观察', 'Observe');
  const wfSum = !wfSt ? L('默认观察 · 分级护栏', 'Observe · Tiered guard') : !wfSt.guardActive ? L('护栏未生效', 'Guard inactive') : wfProtectedCnt > 0 ? `${wfModeLbl} · ${L(`${wfProtectedCnt} 项目受保护`, `${wfProtectedCnt} protected`)}` : wfModeLbl;

  const capHtml =
    base.modules?.claudeUxHideSidebarProjects !== true
      ? `${sw(L, 'sidebarProjectCapEnabled', '侧栏项目区对话上限', 'Cap Sidebar Project Chats', '防止单个展开项目占满左侧栏，按公平注水算法分配展示名额并置顶保护运行/待确认对话', 'Prevents one expanded project from flooding the sidebar using fair water-filling with active/pending priority', p.sidebarProjectCapEnabled !== false)}${
          p.sidebarProjectCapEnabled !== false
            ? `${seg(L, 'sidebarProjectMaxPerProject', '单项目最多显示对话', 'Max Chats per Project', '', '', [...valOpts(['3', '4', '5', '8']), ['0', '不限', 'All']], String(p.sidebarProjectMaxPerProject ?? 4), 'studio-num')}${seg(L, 'sidebarProjectMaxTotal', '项目区总计最多显示', 'Total Project Chats Cap', '', '', [...valOpts(['6', '8', '10', '12']), ['0', '不限', 'All']], String(p.sidebarProjectMaxTotal ?? 8), 'studio-num')}${seg(L, 'sidebarProjectSortMode', '侧栏项目排序方式', 'Sidebar Project Order', '控制左侧栏项目列表排序，避免后台任务刷新导致项目乱跳', 'Controls sidebar project ordering to prevent jumping during background activity', [['recent', '最近活跃', 'Recent'], ['fixed', '固定顺序', 'Fixed'], ['name', '按名称', 'Name'], ['usage', '按用量', 'Usage']], p.sidebarProjectSortMode || 'recent', 'studio', true)}${
                (p.sidebarProjectSortMode || 'recent') === 'recent'
                  ? seg(L, 'sidebarProjectSortCooldownSec', '最近活跃重排冷却', 'Recent Reorder Cooldown', '冷却期内锁定项目顺序，仅在超时、增删项目或点击手动刷新时重排', 'Locks project order during cooldown; reorders on expiry, project add/remove, or manual refresh', [['60', '1m'], ['300', '5m'], ['0', '仅手动刷新', 'Manual only']], String(p.sidebarProjectSortCooldownSec ?? 300), 'studio-num')
                  : ''
              }`
            : ''
        }`
      : '';

  return `${secL(
    L,
    'Overview 与底栏胶囊',
    'Overview & Footer Capsules',
    `${sw(L, 'overviewUsageEnabled', 'Overview 用量统计卡片', 'Overview Usage Card', '在右侧概览中展示日 / 周 / 月 Token 与分模型用量柱状图', 'Displays daily / weekly / monthly token & model charts in Overview', p.overviewUsageEnabled)}${
      p.overviewUsageEnabled ? seg(L, 'overviewUsageDefaultPeriod', '默认统计周期', 'Default Period', '', '', [['day', '日', 'Day'], ['week', '周', 'Week'], ['month', '月', 'Month']], p.overviewUsageDefaultPeriod) : ''
    }${sw(L, 'maintenanceDigestEnabled', 'Overview 智能维护简报', 'Overview Maintenance Digest', '仅在存在可归档过期对话、已合并工作树或待提炼规范时于概览展示折叠简报', 'Shows a quiet collapsible card in Overview only when stale chats, merged worktrees, or rule-distill candidates exist', p.maintenanceDigestEnabled !== false)}${sw(L, 'subagentFooterEnabled', '子代理底栏胶囊与分屏联动', 'Subagent Footer & Split-Pane', '在主底栏按需展示活跃子代理胶囊（完成后自动退出），并在子代理分屏底栏显示模型、上下文、速度与后台计时', 'Shows an auto-retiring subagent capsule in the main footer plus model, context, speed & task timer pills in the subagent split pane', p.subagentFooterEnabled)}${sw(L, 'claudeUxContextRing', '上下文圆环与限额浮层', 'Context Ring & Quota Popover', '在模型胶囊旁显示实时上下文占用与账号 5h/周限额、一键压缩', 'Shows context ring beside model picker with quotas & Compact', base.modules?.claudeUxContextRing !== false, 'base')}${seg(L, 'quotaDisplayMode', '额度显示方式', 'Quota Display Mode', '控制概览面板与限额浮层中的额度百分比及进度条按「已用」还是「可用」显示', 'Show plan quota percentages and progress bars as Used (default) or Available', [['used', '已用（默认）', 'Used'], ['remaining', '可用（剩余）', 'Available']], p.quotaDisplayMode || 'used')}`
  )}${secL(
    L,
    '侧边栏与工作区页面',
    'Sidebar & Pages',
    `${sw(L, 'claudeUxHideSidebarProjects', '侧栏统一「最近对话」', 'Unified Sidebar Recents', '合并原生项目与普通对话分组，统一按最近时间混排显示', 'Replaces split Projects/Chats with a single chronological Recents list', base.modules?.claudeUxHideSidebarProjects === true, 'base')}${capHtml}${sw(L, 'claudeUxProjects', '项目工作区 (Projects)', 'Projects Workspace', '启用 Claude 风格项目卡片墙、本地 AGENTS 指令与上下文文件管理', 'Enables Claude-style Projects workspace, AGENTS.md & context files', base.modules?.claudeUxProjects !== false, 'base')}${dr(L, 'workspace-ai-suggestions', 'AI 历史对话建议', 'AI Conversation Suggestions', '使用 Gemini 3.8 Flash 基于最近对话推荐新会话起点并自动切换 Worktree', 'Suggests follow-up chats from recent history with cold-start context handoff', aiSum)}${dr(L, 'workspace-git-workflow', 'Git 并行工作流 (Git Workflow)', 'Git Parallel Workflow', '全项目分级分支护栏、Worktree 隔离策略与拦截记录', 'Tiered branch protection, parallel worktree isolation & guard logs', wfSum)}${sw(L, 'claudeUxCustomizations', '技能与自定义页优化', 'Customizations Layout & Import', '增强「技能与自定义」页分类标签与本地技能快捷导入', 'Adds category tabs and quick local skill import', base.modules?.claudeUxCustomizations !== false, 'base')}`
  )}`;
}

export function renderL3AiSuggestions(state, { L }) {
  const cfg = state?.aiSuggestionsCfg || { enabled: true, autoRefresh: true, model: 'gemini-3.8-flash', baseUrl: 'https://generativelanguage.googleapis.com', hasApiKey: false, apiKeySource: 'none', apiKeyMask: '' };
  const activeModel = cfg.model || 'gemini-3.8-flash';
  const activeBase = cfg.baseUrl || 'https://generativelanguage.googleapis.com';
  const testSt = state?.aiSuggestionsTestStatus || null;
  const presets = [['gemini-3.8-flash', '3.8 Flash'], ['gemini-2.5-flash', '2.5 Flash'], ['gemini-2.5-flash-lite', '2.5 Flash-Lite']];
  const keyStatusText = testSt
    ? testSt.message
    : cfg.hasApiKey
      ? `${L('当前 Key', 'Active key')}: ${cfg.apiKeyMask} (${cfg.apiKeySource === 'env' ? L('来自环境变量', 'from env') : L('本地已保存', 'saved locally')})`
      : L('未配置 API Key · 留空时项目页保持静态快捷按钮', 'No API Key configured · static quick pills stay active');
  const statusTone = testSt ? (testSt.busy ? 'muted' : testSt.ok ? 'ok' : 'err') : cfg.hasApiKey ? 'ok' : 'muted';
  const field = (title, desc, body) => dv('field', `${dv('row-title', esc(title))}${desc ? dv('row-desc', esc(desc)) : ''}${body}`);

  const keyField = field(
    L('Gemini API Key', 'Gemini API Key'),
    L('可使用 Google AI Studio 领取的 Ultra 每月赠金对应的 API Key（也可使用环境变量 GEMINI_API_KEY）', 'Works with your Google AI Studio API Key (Ultra monthly credits) or GEMINI_API_KEY env var'),
    `${dv('input-row', `<input type="password" class="agy-ms-input" data-ms-ai-input="apiKey" autocomplete="off" spellcheck="false" placeholder="${esc(cfg.hasApiKey ? `${cfg.apiKeyMask} · ${L('留空保持不变，输入新 Key 将覆盖', 'Leave blank to keep current key')}` : 'AIza...')}" />`)}${dv('status-line', esc(keyStatusText), ` data-tone="${esc(statusTone)}"`)}`
  );
  const modelField = field(
    L('模型 ID', 'Model ID'),
    '',
    `${segGroup(L('常用模型预设', 'Model presets'), presets.map(([val, lbl]) => segBtn(`data-ms-ai-model-preset="${esc(val)}"`, lbl, activeModel === val)).join(''), true, 'group')}${dv('input-row', `<input type="text" class="agy-ms-input" data-ms-ai-input="model" value="${esc(activeModel)}" spellcheck="false" placeholder="gemini-3.8-flash" />`)}`
  );
  const baseField = field(
    L('API Base URL（可选代理地址）', 'API Base URL (Optional)'),
    '',
    dv('input-row', `<input type="url" class="agy-ms-input" data-ms-ai-input="baseUrl" value="${esc(activeBase)}" spellcheck="false" placeholder="https://generativelanguage.googleapis.com" />`)
  );
  const actionTools = tools(`${actBtn('ai-sugg-save', L('保存配置', 'Save'))}${actBtn('ai-sugg-test', L('测试连接', 'Test Connection'))}${cfg.hasApiKey && cfg.apiKeySource === 'config' ? actBtn('ai-sugg-clear-key', L('清除 Key', 'Clear Key'), 'is-danger', ' style="margin-left:auto"') : ''}`);

  return `${card(swList(L, 'ai-sugg', [
    ['enabled', '启用 AI 历史对话建议', 'Enable AI Chat Suggestions', '在项目详情页输入框下方，基于最近 5 条对话与分支状态生成冷启动交接建议', 'Generates 3 follow-up chat pills with cold-start context handoff from recent history', cfg.enabled !== false],
    ['autoRefresh', '指纹变化时自动后台刷新', 'Auto-Refresh on History Change', '仅当近期对话或 Git 分支变化且超出冷却时间时后台刷新一次，并缓存结果', 'Refreshes in background only when recent chat/git fingerprint changes beyond cooldown', cfg.autoRefresh !== false],
  ]))}${secL(L, 'Gemini API 凭据与模型', 'Gemini API Key & Model', `${keyField}${modelField}${baseField}${actionTools}`)}${dv('note', esc(L('隐私与额度说明：API Key 仅保存在本地 ~/.gemini/antigravity/anti-claude/project-suggestions-config.json（0600 权限），不会出现在设置 JSON 导出中；每次建议仅发送最近 5 条对话的脱水摘要（约 800 tokens），不占用 Antigravity 桌面模型主额度。', 'Security & quota note: Your API key stays strictly in local project-suggestions-config.json (0600) and is excluded from Settings JSON exports. Each refresh sends only a compact summary (~800 tokens) and does not consume Antigravity quota.')))}`;
}

export function renderL3GitWorkflow(state, { L }) {
  const st = state?.gitWorkflowStatus || null;
  const policy = st?.policy || { defaultMode: 'observe', blockForcePushProtected: true, blockPushTags: false, projects: {} };
  const projects = Array.isArray(st?.projectsSummary) ? st.projectsSummary : [];
  const stale = Array.isArray(st?.staleProjects) ? st.staleProjects : [];
  const events = Array.isArray(st?.recentEvents) ? st.recentEvents.slice(0, 5) : [];

  const healthWarnHtml =
    st && (!st.guardActive || st.hookNode?.pinned === false)
      ? dv(
          'wf-warn',
          `${dv('wf-warn-txt', `<strong>${esc(L('护栏未生效', 'Guard inactive'))}</strong>：${esc(
            !st.pluginInstalled
              ? L('原生插件 maga-git-workflow 尚未同步或文件缺失。', 'Native plugin maga-git-workflow is not synced or incomplete.')
              : !st.hookNode?.ok
                ? L(`Hook Node 路径不可用（${st.hookNode?.nodeBin || 'node'}），升级 Node 后请重新同步。`, `Hook Node binary is unavailable (${st.hookNode?.nodeBin || 'node'}). Re-sync plugin to refresh path.`)
                : L('hooks.json 未使用固定 Node 绝对路径，请重新同步插件。', 'hooks.json is using an unpinned node path. Re-sync plugin to pin binary.')
          )}`)}${actBtn('sync-git-workflow-plugin', L('重新同步', 'Re-Sync'))}`,
          ' data-ms-wf-warn="true"'
        )
      : '';

  const remoteKillTitle = L(
    '共享护栏：保护合租节点，拦截泛化 pkill、非临时目录 rsync --delete 及远端 git reset/clean；独占自主：仅在根目录/容器目录清空（/、~、/mnt/shared/<repo>、datasets/checkpoints、.git）、系统守护进程/广播 kill、调度器删任务与 DeleteConversation 时弹窗确认',
    'Shared Guard: protects co-tenants and gates broad pkill, non-disposable rsync --delete, and remote git reset/clean; Dedicated Autonomous: only prompts on catastrophic root/container wipes (/, ~, /mnt/shared/<repo>, datasets/checkpoints, .git), system daemon/broadcast kills, scheduler deletes, and DeleteConversation'
  );
  const rkLabel = L('远端安全守卫', 'Remote Safety Guard');
  const modeOpts = [['default', L('默认', 'Default')], ['observe', L('观察', 'Observe')], ['protect-main', L('护主干', 'Protect')], ['worktree-only', L('工作树', 'Worktree')]];
  const rkOpts = [['guarded', L('共享护栏', 'Shared Guard')], ['dedicated', L('独占自主', 'Dedicated Autonomous')]];

  const projectsHtml = projects.length
    ? projects
        .map((proj) => {
          const dir = esc(proj.dirPath);
          const ctrlHtml = proj.localGuardrailActive
            ? sp('wf-lock', esc(L('工作树 · 仓库护栏', 'Worktree · Repo Guard')))
            : segGroup(proj.name, modeOpts.map(([val, lbl]) => segBtn(`role="radio" data-ms-wf-proj-dir="${dir}" data-ms-wf-proj-mode="${esc(val)}"`, lbl, val === 'default' ? !proj.overrideMode : proj.overrideMode === val)).join(''));
          const rkVal = proj.remoteKill === 'dedicated' ? 'dedicated' : 'guarded';
          const rkHtml = dv('wf-proj-sub', `${sp('wf-sub-lbl', esc(rkLabel))}${segGroup(`${proj.name} ${rkLabel}`, rkOpts.map(([val, lbl]) => segBtn(`role="radio" data-ms-wf-proj-dir="${dir}" data-ms-wf-proj-remote-kill="${esc(val)}"`, lbl, rkVal === val)).join(''))}`, ` title="${esc(remoteKillTitle)}"`);
          return dv('wf-proj-row', `${rowText(proj.name, proj.dirPath)}${ctrlHtml}${rkHtml}`);
        })
        .join('')
    : descRow(state?.gitWorkflowLoading ? L('正在扫描已授权 Git 项目…', 'Scanning registered Git projects…') : L('暂未检测到本地 Git 项目；任何新打开的项目均可自动受控。', 'No local Git projects detected yet.'));

  const staleHtml = stale.length
    ? tools(`${sp('row-desc', esc(L(`检测到 ${stale.length} 条已移动/删除项目的策略残留`, `${stale.length} stale project entries detected`)), ' style="margin-right:auto"')}${actBtn('prune-git-workflow-stale', L('清理残留', 'Prune Stale'))}`, ' style="border-top:1px solid var(--ms-border)"')
    : '';

  const eventsHtml = events.length
    ? events
        .map((ev) => {
          const tsLabel = ev.ts ? new Date(ev.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
          return dv('wf-event-row', `${dv('wf-event-meta', `${sp('wf-event-repo', esc(ev.repoName || L('策略保护', 'Policy')))}${sp('wf-event-mode', esc(ev.mode))}${tsLabel ? sp('wf-event-time', esc(tsLabel)) : ''}`)}${dv('wf-event-reason', esc(ev.reason))}`);
        })
        .join('')
    : descRow(L('近期无护栏拦截记录。', 'No recent guard blocks recorded.'));

  return `${healthWarnHtml}${secL(
    L,
    '全局默认策略与安全基线',
    'Global Defaults & Safety',
    `${seg(L, 'defaultMode', '新项目默认级别', 'Default Project Tier', '观察零打扰（仅防强制推送主干并自动追踪 Worktree）；护主干禁止直改主干；工作树锁死主目录', 'Observe (zero friction + force-push guard + auto worktree tracking); Protect Main; or strict Worktree-Only', [['observe', '观察', 'Observe'], ['protect-main', '护主干', 'Protect Main'], ['worktree-only', '工作树', 'Worktree']], policy.defaultMode || 'observe', 'wf-global', true)}${swList(L, 'wf-global', [
      ['blockForcePushProtected', '禁止强制推送受保护主干', 'Block Force-Push to Protected Branches', '拦截对 main / master / origin/HEAD 的 --force 与 +refspec 推送', 'Blocks --force and +refspec pushes targeting main / master / origin/HEAD', policy.blockForcePushProtected !== false],
      ['blockPushTags', '全局禁止 git push --tags', 'Block Bulk git push --tags', '默认仅建议在历史 Tag 较杂的仓库开启；单 Tag 显式推送始终放行', 'Blocks bulk --tags pushes while allowing explicit single-tag pushes', policy.blockPushTags === true],
    ])}`
  )}${secL(L, '分项目隔离级别', 'Per-Project Tiers', `${projectsHtml}${staleHtml}`)}${sec(L(`最近拦截记录（24h：${st?.denyCount24h || 0} 次）`, `Recent Guard Blocks (24h: ${st?.denyCount24h || 0})`), eventsHtml)}${secL(L, '原生插件与工具', 'Native Plugin & CLI', tools(actBtn('sync-git-workflow-plugin', L('同步原生插件', 'Sync Native Plugin'))))}${dv('note', esc(L('零仓库污染：分级策略集中保存在 ~/.gemini/antigravity/anti-claude/git-workflow-policy.json，不会往项目写入配置文件；Node 仓库仅在存在 node_modules 时于未跟踪的 .git/info/exclude 中排重。本地 Hook 属于客户端防呆护栏，关键仓库仍建议同时开启远端分支保护。', 'Zero repo pollution: policies live centrally in git-workflow-policy.json (Node repos only touch untracked .git/info/exclude when node_modules exists). Client hooks complement server-side remote branch protection.')))}`;
}

export function renderL2Appearance(p, base, { L }) {
  return card(
    `${sw(L, 'i18n', '中文界面汉化', 'Chinese UI Localization', '将 Antigravity 原生界面与 AGY Studio 面板切换为简体中文', 'Translates Antigravity UI & AGY Studio settings into Simplified Chinese', Boolean(base.modules?.i18n), 'base')}${seg(L, 'cjkFontScale', '中文字体字高校准', 'CJK Optical Font Scale', '校准苹方汉字与西文的视觉高度比例（95% 为均衡默认）', 'Calibrates CJK glyph height relative to Latin characters', pctOpts(['94.5', '95', '100']), base.cjkFontScale || '95', 'cjk')}${seg(L, 'motionLevel', '交互动效强度', 'Animation & Motion', '控制侧栏滑入、胶囊切换与 Effort Bar 动画节奏', 'Controls panel transitions, capsules & Effort Bar animation pace', [['full', '完整', 'Full'], ['reduced', '精简', 'Reduced'], ['off', '关闭', 'Off']], p.motionLevel)}`
  );
}
