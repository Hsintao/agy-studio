/**
 * Pure-DOM Hard-Problem `/boost` Escalation Card & Native Slash Dispatcher (`studio/modules/boost-escalate-card.mjs`):
 * - Leaf module imported by `opus-gate-pill.mjs` and `autonomy-pill.mjs` (keeps `autonomy-pill.mjs` < 2,000 lines).
 * - Zero unsafe HTML sinks (`innerHTML` etc.); uses `document.createElement` + `textContent` + `markOwn`.
 * - Verifies native `boost` presence in `agentProps.slashCommandItems` before showing UI or dispatching.
 */
import { markOwn } from '../core/dom.mjs';

function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  markOwn(el);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

export function findAgentPropsWithSlash(box) {
  if (!box || typeof box !== 'object') return null;
  const fk = Object.keys(box).find((k) => k.startsWith('__reactFiber$'));
  let fiber = fk ? box[fk] : null;
  for (let i = 0; i < 120 && fiber; i += 1) {
    const p = fiber.memoizedProps;
    if (p && typeof p.handleSubmit === 'function' && Array.isArray(p.slashCommandItems)) {
      return p;
    }
    fiber = fiber.return;
  }
  return null;
}

export function findBoostSlashCommandDef(box) {
  const agentProps = findAgentPropsWithSlash(box);
  if (!agentProps) return null;
  const boostDef = agentProps.slashCommandItems.find(
    (x) => x && (x.title === 'boost' || (x.info && x.info.name === 'boost'))
  );
  if (!boostDef || !boostDef.info) return null;
  return { agentProps, boostDef };
}

export function hasNativeBoostSlashCommand(box) {
  return Boolean(findBoostSlashCommandDef(box));
}

export function dispatchNativeBoostSlash(box, briefText = '') {
  const found = findBoostSlashCommandDef(box);
  if (!found) return false;
  const { agentProps, boostDef } = found;
  const cleanBrief = String(briefText || '').trim();
  const submitItems = [
    {
      $typeName: 'exa.codeium_common_pb.TextOrScopeItem',
      chunk: {
        case: 'item',
        value: {
          $typeName: 'exa.codeium_common_pb.ContextScopeItem',
          scopeItem: {
            case: 'slashCommand',
            value: {
              $typeName: 'exa.codeium_common_pb.SlashCommandScopeItem',
              argumentValues: {},
              info: boostDef.info,
            },
          },
        },
      },
    },
    {
      $typeName: 'exa.codeium_common_pb.TextOrScopeItem',
      chunk: {
        case: 'text',
        value: cleanBrief ? ` ${cleanBrief}` : ' ',
      },
    },
  ];
  try {
    const res = agentProps.handleSubmit(submitItems, [], () => {});
    Promise.resolve(res).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

export function computeBoostCardSig(prop, boostState) {
  if (!prop) return '';
  return [
    'boost',
    prop.key || prop.diffHash || prop.ts || '',
    prop.errorSig || prop.lastErrorSig || '',
    prop.errorSigCount || prop.consecutiveErrors || 0,
    boostState?.loading ? 1 : 0,
    boostState?.sending ? 1 : 0,
    boostState?.editing ? 1 : 0,
    boostState?.brief || '',
    boostState?.draft || '',
    boostState?.error || '',
  ].join(':');
}

export function appendBoostEscalateCardToFragment(
  frag,
  { cid, prop, boostState = {}, isZh = false, isRunning = false, onDraftChange } = {}
) {
  if (!frag || !prop) return null;
  const tr = (zh, en) => (isZh ? zh : en);
  const count = Number(prop.errorSigCount || prop.consecutiveErrors || 5);
  const card = makeEl('div', 'agy-am-card is-boost');

  const hdr = makeEl('div', 'agy-am-card-hdr');
  hdr.append(
    makeEl('span', 'agy-am-card-title', tr('⚡ 疑难卡点 · 建议 /boost', '⚡ Hard Problem · Try /boost')),
    makeEl('span', 'agy-am-card-tag', `${count}x`)
  );
  card.appendChild(hdr);

  const descText = prop.formattedReason || prop.errorSig || prop.reason || tr('检测到持续失败循环，建议切换 /boost 深度攻坚', 'Persistent failure loop detected; escalate to /boost');
  card.appendChild(makeEl('div', 'agy-am-card-desc', descText));

  const effectiveBrief = String(
    boostState.draft !== undefined && boostState.draft !== null
      ? boostState.draft
      : boostState.brief || ''
  );

  if (boostState.editing) {
    let textarea = boostState.textareaEl;
    const doc = frag.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!textarea && doc) {
      textarea = doc.createElement('textarea');
      markOwn(textarea);
      textarea.className = 'agy-am-input agy-am-textarea agy-boost-textarea';
      textarea.rows = 4;
      textarea.maxLength = 2000;
      textarea.setAttribute('data-agy-boost-input', cid || '');
      textarea.addEventListener('input', () => {
        onDraftChange?.(textarea.value);
      });
      boostState.textareaEl = textarea;
    }
    if (textarea) {
      textarea.disabled = Boolean(boostState.sending);
      textarea.placeholder = tr('输入或微调给 /boost 的上下文简报…', 'Edit distilled /boost brief…');
      const isFocused = doc && doc.activeElement === textarea;
      if (!isFocused && textarea.value !== effectiveBrief) {
        textarea.value = effectiveBrief;
      }
      card.appendChild(textarea);
    }
  } else {
    const previewText = boostState.loading && !effectiveBrief
      ? tr('正在蒸馏故障上下文简报…', 'Distilling failure context brief…')
      : effectiveBrief || tr('将携带当前失败签名与关联文件开启 /boost', 'Launches /boost with current failure signature & files');
    const pre = makeEl('div', 'agy-boost-preview', previewText);
    card.appendChild(pre);
  }

  if (boostState.error) {
    card.appendChild(makeEl('div', 'agy-am-warn-note', boostState.error));
  }

  const row = makeEl('div', 'agy-am-btn-row');
  const sendBtn = makeEl(
    'button',
    'agy-am-btn is-primary',
    boostState.sending ? tr('正在开启 /boost…', 'Launching /boost…') : tr('一键开启 /boost', 'Run /boost')
  );
  sendBtn.type = 'button';
  sendBtn.disabled = Boolean(isRunning || boostState.sending);
  sendBtn.setAttribute('data-agy-auto-action', 'boost-send');

  const editBtn = makeEl(
    'button',
    'agy-am-btn is-ghost',
    boostState.editing ? tr('预览', 'Preview') : tr('编辑后发送', 'Edit brief')
  );
  editBtn.type = 'button';
  editBtn.disabled = Boolean(boostState.sending);
  editBtn.setAttribute('data-agy-auto-action', 'boost-toggle-edit');

  const revBtn = makeEl('button', 'agy-am-btn is-ghost', tr('改用审查', 'Review'));
  revBtn.type = 'button';
  revBtn.disabled = Boolean(isRunning || boostState.sending);
  revBtn.setAttribute('data-agy-auto-action', 'review');

  const disBtn = makeEl('button', 'agy-am-btn is-ghost', tr('忽略', 'Dismiss'));
  disBtn.type = 'button';
  disBtn.setAttribute('data-agy-auto-action', 'dismiss-review');

  row.append(sendBtn, editBtn, revBtn, disBtn);
  card.appendChild(row);
  frag.appendChild(card);
  return card;
}
