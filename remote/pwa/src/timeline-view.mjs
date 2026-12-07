/**
 * AGY Studio Remote PWA — Conversation Timeline, Step Cards & Waiting Step Cards
 * Strict invariant: NEVER use unsafe HTML injection APIs; build DOM with createElement + textContent only.
 */
import {
  appendNodes,
  buildTimelineLoadingSkeleton,
  clearNode,
  copyTextWithFeedback,
  el,
  findConversationMeta,
  formatTime,
  hasBackgroundTasks,
  isConversationTurnActive,
  isRunningStatus,
  normalizeRunStatus,
  normalizeStepStatus,
} from './ui-helpers.mjs';

const BARE_URL_RE = /https?:\/\/[^\s<>"'`\u3000-\u303f\uff00-\uffef]+/gi;

function trimTrailingUrlPunct(rawUrl) {
  let url = String(rawUrl || '');
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (/[.,;:!?。，；：！？》】」』]/.test(last)) {
      url = url.slice(0, -1);
      continue;
    }
    if (last === ')' && (url.match(/\(/g)?.length || 0) < (url.match(/\)/g)?.length || 0)) {
      url = url.slice(0, -1);
      continue;
    }
    if (last === ']' && (url.match(/\[/g)?.length || 0) < (url.match(/\]/g)?.length || 0)) {
      url = url.slice(0, -1);
      continue;
    }
    break;
  }
  return url;
}

function appendPlainTextWithLinks(parent, text) {
  if (!text) return;
  BARE_URL_RE.lastIndex = 0;
  let lastIdx = 0;
  let m;
  while ((m = BARE_URL_RE.exec(text)) !== null) {
    const raw = m[0];
    const cleanUrl = trimTrailingUrlPunct(raw);
    if (!cleanUrl || cleanUrl.length < 10) continue;
    if (m.index > lastIdx) {
      parent.appendChild(document.createTextNode(text.slice(lastIdx, m.index)));
    }
    parent.appendChild(
      el('a', {
        className: 'rc-md-link',
        href: cleanUrl,
        target: '_blank',
        rel: 'noopener noreferrer',
        text: cleanUrl,
      })
    );
    const trailing = raw.slice(cleanUrl.length);
    if (trailing) {
      parent.appendChild(document.createTextNode(trailing));
    }
    lastIdx = m.index + raw.length;
  }
  if (lastIdx < text.length) {
    parent.appendChild(document.createTextNode(text.slice(lastIdx)));
  }
}

function extractBrainArtifactFromFileUrl(href) {
  const m = /^file:\/\/.*\/brain\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([A-Za-z0-9._-]{1,128}\.md)(?:#.*)?$/i.exec(
    String(href || '')
  );
  if (!m) return null;
  return { cascadeId: m[1], fileName: m[2] };
}

function appendInlineMarkdown(parent, line, depth = 0, mdOpts = null) {
  const tokenRe = /\[([^\]\n]+)\]\(([^)\s]+)\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|\*([^*\n]+)\*/g;
  let lastIdx = 0;
  let match;
  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > lastIdx) {
      appendPlainTextWithLinks(parent, line.slice(lastIdx, match.index));
    }
    if (match[1] !== undefined && match[2] !== undefined) {
      const label = match[1];
      const href = match[2];
      if (/^https?:\/\//i.test(href)) {
        parent.appendChild(
          el('a', {
            className: 'rc-md-link',
            href,
            target: '_blank',
            rel: 'noopener noreferrer',
            text: label,
          })
        );
      } else if (/^file:\/\//i.test(href)) {
        const artifactRef = mdOpts?.onOpenArtifact ? extractBrainArtifactFromFileUrl(href) : null;
        if (artifactRef) {
          parent.appendChild(
            el('button', {
              type: 'button',
              className: 'rc-md-artifact-link',
              title: `查看文档 ${artifactRef.fileName}`,
              text: `📄 ${label}`,
              onClick: () => mdOpts.onOpenArtifact(artifactRef.cascadeId, artifactRef.fileName),
            })
          );
        } else if (mdOpts?.onDownloadFile) {
          parent.appendChild(
            el('button', {
              type: 'button',
              className: 'rc-md-file-dl',
              title: `下载 ${label}`,
              text: `⬇ ${label}`,
              onClick: () => mdOpts.onDownloadFile(href),
            })
          );
        } else {
          parent.appendChild(el('code', { className: 'rc-md-file', text: label }));
        }
      } else {
        parent.appendChild(document.createTextNode(match[0]));
      }
    } else if (match[3] !== undefined) {
      parent.appendChild(el('code', { className: 'rc-md-code', text: match[3] }));
    } else if (match[4] !== undefined) {
      const strong = el('strong');
      if (depth < 2) {
        appendInlineMarkdown(strong, match[4], depth + 1, mdOpts);
      } else {
        strong.textContent = match[4];
      }
      parent.appendChild(strong);
    } else if (match[5] !== undefined) {
      const del = el('del', { className: 'rc-md-del' });
      if (depth < 2) {
        appendInlineMarkdown(del, match[5], depth + 1, mdOpts);
      } else {
        del.textContent = match[5];
      }
      parent.appendChild(del);
    } else if (match[6] !== undefined) {
      const em = el('em');
      if (depth < 2) {
        appendInlineMarkdown(em, match[6], depth + 1, mdOpts);
      } else {
        em.textContent = match[6];
      }
      parent.appendChild(em);
    }
    lastIdx = tokenRe.lastIndex;
  }
  if (lastIdx < line.length) {
    appendPlainTextWithLinks(parent, line.slice(lastIdx));
  }
}

function parseTableCells(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed || !trimmed.includes('|')) return null;
  let inner = trimmed;
  if (inner.startsWith('|')) inner = inner.slice(1);
  if (inner.endsWith('|') && !inner.endsWith('\\|')) inner = inner.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let idx = 0; idx < inner.length; idx++) {
    if (inner[idx] === '\\' && inner[idx + 1] === '|') {
      cur += '|';
      idx += 1;
    } else if (inner[idx] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += inner[idx];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAlignments(line) {
  const cells = parseTableCells(line);
  if (!cells || cells.length === 0) return null;
  const aligns = [];
  for (const cell of cells) {
    const clean = cell.replace(/\s+/g, '');
    if (!/^:?-{3,}:?$/.test(clean)) return null;
    if (clean.startsWith(':') && clean.endsWith(':')) aligns.push('center');
    else if (clean.endsWith(':')) aligns.push('right');
    else aligns.push('left');
  }
  return aligns;
}

export function renderSafeMarkdown(text, mdOpts = null) {
  const root = el('div', { className: 'rc-md' });
  const src = String(text ?? '').replace(/\r\n?/g, '\n');
  const lines = src.split('\n');
  let i = 0;
  let paraLines = [];

  const flushParagraph = () => {
    if (paraLines.length === 0) return;
    const p = el('p', { className: 'rc-md-p' });
    paraLines.forEach((ln, idx) => {
      if (idx > 0) p.appendChild(document.createElement('br'));
      appendInlineMarkdown(p, ln, 0, mdOpts);
    });
    root.appendChild(p);
    paraLines = [];
  };

  while (i < lines.length) {
    const line = lines[i];
    const fenceStart = /^\s*```([^\s`]*)\s*$/.exec(line);
    if (fenceStart) {
      flushParagraph();
      const lang = (fenceStart[1] || '').trim();
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const codeText = codeLines.join('\n');
      const copyBtn = el('button', {
        type: 'button',
        className: 'rc-code-copy',
        text: '复制',
        onClick: () => copyTextWithFeedback(copyBtn, codeText),
      });
      root.appendChild(
        el(
          'div',
          { className: 'rc-code-block' },
          el(
            'div',
            { className: 'rc-code-head' },
            el('span', { className: 'rc-code-lang', text: lang || 'code' }),
            copyBtn
          ),
          el('pre', { className: 'rc-pre', text: codeText })
        )
      );
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      i += 1;
      continue;
    }

    if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) {
      flushParagraph();
      root.appendChild(el('hr', { className: 'rc-md-hr' }));
      i += 1;
      continue;
    }

    const hdrMatch = /^\s*(#{1,4})\s+(.+)$/.exec(line);
    if (hdrMatch) {
      flushParagraph();
      const lvl = Math.min(4, hdrMatch[1].length);
      const h = el('div', { className: 'rc-md-h', 'data-level': String(lvl) });
      appendInlineMarkdown(h, hdrMatch[2]);
      root.appendChild(h);
      i += 1;
      continue;
    }

    const quoteMatch = /^\s*>\s?(.*)$/.exec(line);
    if (quoteMatch) {
      flushParagraph();
      const q = el('div', { className: 'rc-md-quote' });
      appendInlineMarkdown(q, quoteMatch[1]);
      root.appendChild(q);
      i += 1;
      continue;
    }

    const listMatch = /^(\s*)(?:([-*])|(\d+\.))\s+(.+)$/.exec(line);
    if (listMatch) {
      flushParagraph();
      const depth = Math.min(2, Math.floor((listMatch[1] || '').length / 2));
      const marker = listMatch[3] || '•';
      const bodyEl = el('div', { className: 'rc-md-li-body' });
      appendInlineMarkdown(bodyEl, listMatch[4]);
      root.appendChild(
        el(
          'div',
          { className: 'rc-md-li', 'data-depth': String(depth) },
          el('span', { className: 'rc-md-li-marker', text: marker }),
          bodyEl
        )
      );
      i += 1;
      continue;
    }

    if (i + 1 < lines.length && line.includes('|') && lines[i + 1].includes('-')) {
      const headerCells = parseTableCells(line);
      const aligns = parseTableAlignments(lines[i + 1]);
      if (headerCells && aligns && headerCells.length >= 2 && headerCells.length === aligns.length) {
        flushParagraph();
        const theadRow = el('tr');
        headerCells.forEach((cellText, colIdx) => {
          const th = el('th', { 'data-align': aligns[colIdx] });
          appendInlineMarkdown(th, cellText);
          theadRow.appendChild(th);
        });
        const tbody = el('tbody');
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          const rowCells = parseTableCells(lines[i]);
          if (!rowCells || rowCells.length === 0) break;
          const tr = el('tr');
          for (let colIdx = 0; colIdx < aligns.length; colIdx++) {
            const td = el('td', { 'data-align': aligns[colIdx] });
            appendInlineMarkdown(td, rowCells[colIdx] ?? '');
            tr.appendChild(td);
          }
          tbody.appendChild(tr);
          i += 1;
        }
        root.appendChild(
          el(
            'div',
            { className: 'rc-md-table-wrap' },
            el('table', { className: 'rc-md-table' }, el('thead', {}, theadRow), tbody)
          )
        );
        continue;
      }
    }

    paraLines.push(line);
    i += 1;
  }
  flushParagraph();
  return root;
}

const SILENT_RESUME_SENTINEL = '\u2063\u200B\u2063';

const TOOL_CATEGORY_LABELS = [
  [/^(?:read_file|view_file|viewFile|view_file_outline|view_code_item|read_resource)$/i, '读取'],
  [/^(?:edit_file|write_file|write_to_file|replace_file_content|multi_replace_file_content|codeAction)$/i, '代码编辑'],
  [/^(?:run_command|runCommand|command_status|send_command_input|manage_task)$/i, '命令'],
  [/^(?:grep|grep_search|find_by_name|list_dir|list_resources)$/i, '搜索'],
  [/^(?:search_web|read_url_content|search_marketplace|mcpTool|call_mcp_tool)$/i, '外部工具'],
  [/^(?:enter_plan_mode|exit_plan_mode)$/i, '规划'],
  [/^(?:update_steps|update_focus)$/i, '进度'],
  [/^(?:schedule)$/i, '定时'],
  [/^(?:read_board|post_message|swarm|swarm_wait|invoke_subagent|send_message|run_workflow)$/i, '协作'],
];

const openDetailKeysByCid = new Map(); // cid -> Set<string>

function getOpenDetailKeySet(cid) {
  const key = String(cid || '__default__');
  let set = openDetailKeysByCid.get(key);
  if (!set) {
    set = new Set();
    openDetailKeysByCid.set(key, set);
    if (openDetailKeysByCid.size > 32) {
      const oldest = openDetailKeysByCid.keys().next().value;
      if (oldest !== undefined) openDetailKeysByCid.delete(oldest);
    }
  }
  return set;
}

function captureOpenDetailsFromDom(container, cid) {
  if (!container || !cid) return;
  const set = getOpenDetailKeySet(cid);
  const nodes = container.querySelectorAll?.('details[data-detail-key]');
  if (!nodes || nodes.length === 0) return;
  for (const node of nodes) {
    const dk = node.getAttribute('data-detail-key');
    if (!dk) continue;
    if (node.open) set.add(dk);
    else set.delete(dk);
  }
}

function makeTrackedDetails(props, detailKey, cid, ...children) {
  const openSet = cid ? getOpenDetailKeySet(cid) : null;
  const isOpen = detailKey && openSet ? openSet.has(detailKey) : Boolean(props?.open);
  const lazyIdx = children.findIndex((ch) => typeof ch === 'function');
  const lazyFn = lazyIdx !== -1 ? children[lazyIdx] : null;
  const staticChildren = lazyIdx !== -1 ? children.filter((_, i) => i !== lazyIdx) : children;
  const detailsEl = el(
    'details',
    { ...props, ...(detailKey ? { 'data-detail-key': detailKey } : {}), ...(isOpen ? { open: true } : {}) },
    ...staticChildren
  );
  let hydrated = !lazyFn;
  const hydrate = () => {
    if (hydrated || !lazyFn) return;
    hydrated = true;
    const built = lazyFn();
    if (Array.isArray(built)) appendNodes(detailsEl, ...built);
    else if (built) appendNodes(detailsEl, built);
  };
  if (isOpen) hydrate();
  if ((detailKey && openSet) || lazyFn) {
    detailsEl.addEventListener('toggle', () => {
      if (detailsEl.open) {
        hydrate();
        if (detailKey && openSet) openSet.add(detailKey);
      } else if (detailKey && openSet) {
        openSet.delete(detailKey);
      }
    });
  }
  return detailsEl;
}

function unwrapNestedString(val) {
  if (typeof val !== 'string') return '';
  let s = val.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      const unq = JSON.parse(s);
      if (typeof unq === 'string') s = unq.trim();
    } catch {}
  }
  return s;
}

function parseToolArgsObject(rawArgs) {
  if (!rawArgs) return null;
  if (typeof rawArgs === 'object' && !Array.isArray(rawArgs)) return rawArgs;
  if (typeof rawArgs !== 'string') return null;
  const trimmed = rawArgs.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function shortenDisplayPath(rawPath) {
  const line = unwrapNestedString(rawPath).split('\n')[0];
  if (!line) return '';
  const norm = line.replace(/\\/g, '/');
  if (norm.startsWith('/') || /^[A-Za-z]:\//.test(norm)) {
    const parts = norm.split('/').filter(Boolean);
    return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : norm;
  }
  return line;
}

function humanizeToolCategory(toolName) {
  const clean = String(toolName || '').trim();
  if (!clean) return '操作';
  for (const [re, label] of TOOL_CATEGORY_LABELS) {
    if (re.test(clean)) return label;
  }
  return clean;
}

function parseChecklistSteps(parsed) {
  const rawSteps = parsed?.steps ?? parsed?.Steps;
  let arr = Array.isArray(rawSteps) ? rawSteps : null;
  if (!arr && typeof rawSteps === 'string') {
    try {
      const dec = JSON.parse(rawSteps);
      if (Array.isArray(dec)) arr = dec;
    } catch {}
  }
  if (!arr || arr.length === 0) return null;
  const items = [];
  for (const s of arr) {
    if (!s || typeof s !== 'object') continue;
    const title = unwrapNestedString(String(s.title || s.Title || '')).trim();
    const status = unwrapNestedString(String(s.status || s.Status || 'pending')).toLowerCase();
    if (title) items.push({ title, status });
  }
  if (items.length === 0) return null;
  const done = items.filter((x) => x.status === 'done').length;
  const inProgress = items.filter((x) => x.status === 'in_progress').length;
  return { items, done, inProgress, total: items.length };
}

function extractToolPreview(tc, fallbackText = '') {
  const name = String(tc?.name || tc?.toolName || '').trim();
  const parsed = parseToolArgsObject(tc?.args ?? tc?.arguments ?? tc?.argumentsJson ?? '');
  if (parsed) {
    if (/^update_steps$/i.test(name)) {
      const cl = parseChecklistSteps(parsed);
      if (cl) {
        const active = cl.items.find((x) => x.status === 'in_progress');
        return active ? `${cl.done}/${cl.total} · ${active.title}`.slice(0, 72) : `已完成 ${cl.done}/${cl.total} 项`;
      }
    }
    if (/^invoke_subagent$/i.test(name)) {
      const role = unwrapNestedString(String(parsed.Role || parsed.role || parsed.TypeName || ''));
      const prompt = unwrapNestedString(String(parsed.Prompt || parsed.prompt || ''));
      const combined = [role, prompt].filter(Boolean).join(' · ');
      if (combined) return combined.slice(0, 72);
    }
    const candidate =
      parsed.toolSummary ||
      parsed.focus ||
      parsed.CommandLine ||
      parsed.commandLine ||
      parsed.command ||
      parsed.Path ||
      parsed.path ||
      parsed.AbsolutePath ||
      parsed.TargetFile ||
      parsed.Query ||
      parsed.query ||
      parsed.Description ||
      parsed.Prompt ||
      parsed.Action ||
      '';
    if (typeof candidate === 'string' && candidate.trim()) {
      const unq = unwrapNestedString(candidate);
      if (unq) {
        if (/path|file/i.test(Object.keys(parsed).find((k) => parsed[k] === candidate) || '') || /^[A-Za-z]:[\\/]|^\//.test(unq)) {
          return shortenDisplayPath(unq).slice(0, 72);
        }
        return unq.split('\n')[0].slice(0, 72);
      }
    }
  }
  const direct = unwrapNestedString(String(fallbackText || ''));
  if (direct) return direct.split('\n')[0].slice(0, 72);
  const rawArgs = tc?.args ?? tc?.arguments ?? tc?.argumentsJson ?? '';
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim();
    if (trimmed && trimmed !== '{}' && trimmed !== 'null' && trimmed !== '[]') {
      return trimmed.split('\n')[0].slice(0, 72);
    }
  }
  return '';
}

function isInternalSystemStep(step) {
  const t = String(step?.type || '');
  return t === 'SYSTEM_MESSAGE' || t === '101';
}

function isActivityStep(step) {
  const t = String(step?.type || '');
  if (t === 'TOOL_CALL' || t === 'GENERIC' || t === '132') {
    return !step?.error || (Array.isArray(step?.toolCalls) && step.toolCalls.length > 0);
  }
  if (t === 'PLANNER_RESPONSE' || t === '15') {
    const hasVisibleText = Boolean(String(step?.text || '').trim());
    return !hasVisibleText && !step?.error;
  }
  return false;
}

function isVisibleActivityStep(step, hideThinkingProse = true) {
  if (!step || !isActivityStep(step)) return false;
  if (Array.isArray(step.toolCalls) && step.toolCalls.length > 0) return true;
  const t = String(step.type || '');
  if ((t === 'TOOL_CALL' || t === 'GENERIC' || t === '132') && String(step.text || '').trim()) {
    return true;
  }
  if (!hideThinkingProse && String(step.thinking || '').trim()) {
    return true;
  }
  return false;
}

function hasUsefulArgs(raw) {
  if (!raw) return false;
  if (typeof raw === 'object') return Object.keys(raw).length > 0;
  const s = String(raw).trim();
  return Boolean(s && s !== '{}' && s !== 'null' && s !== '[]');
}

function buildToolExecutionIndex(steps) {
  const execById = new Map();
  const planArgsById = new Map();
  if (!Array.isArray(steps)) return { execById, planArgsById };
  for (const step of steps) {
    if (!step) continue;
    const t = String(step.type || '');
    const tcs = Array.isArray(step.toolCalls) ? step.toolCalls : [];
    if (t === 'PLANNER_RESPONSE' || t === '15') {
      for (const tc of tcs) {
        if (tc?.id && hasUsefulArgs(tc.args)) planArgsById.set(String(tc.id), { name: tc.name || '', args: tc.args });
      }
    } else if (t === 'TOOL_CALL' || t === 'GENERIC' || t === '132') {
      for (const tc of tcs) {
        if (!tc?.id) continue;
        execById.set(String(tc.id), {
          tc,
          stepIdx: step.idx,
          status: step.status,
          createdAt: step.createdAt || '',
          fallbackText: tcs.length === 1 ? step.text || '' : '',
        });
      }
    }
  }
  return { execById, planArgsById };
}

function buildFormattedToolBody(tc, fallbackText = '') {
  const name = String(tc?.name || tc?.toolName || 'tool').trim();
  const rawArgs = tc?.args ?? tc?.arguments ?? tc?.argumentsJson ?? '';
  const parsed = parseToolArgsObject(rawArgs);
  const outText =
    typeof tc?.output === 'string' ? tc.output : tc?.output ? JSON.stringify(tc.output, null, 2) : '';
  const bodyNodes = [];

  if (parsed && /^(?:run_command|runCommand)$/i.test(name)) {
    const cmd = unwrapNestedString(String(parsed.CommandLine || parsed.commandLine || parsed.command || fallbackText || ''));
    const summary = unwrapNestedString(String(parsed.toolSummary || ''));
    const metaTags = [];
    if (parsed.IsDaemon === true || parsed.IsDaemon === 'true') metaTags.push('后台守护');
    if (parsed.NotificationTimeoutSeconds) metaTags.push(`超时 ${parsed.NotificationTimeoutSeconds}s`);
    if (summary && summary !== cmd) {
      bodyNodes.push(el('div', { className: 'rc-tool-kv-note', text: summary }));
    }
    if (metaTags.length > 0) {
      bodyNodes.push(
        el('div', { className: 'rc-tool-tags' }, ...metaTags.map((t) => el('span', { className: 'rc-pill', 'data-tone': 'info', text: t })))
      );
    }
    if (cmd) {
      const copyBtn = el('button', {
        type: 'button',
        className: 'rc-code-copy',
        text: '复制',
        onClick: () => copyTextWithFeedback(copyBtn, cmd),
      });
      bodyNodes.push(
        el(
          'div',
          { className: 'rc-tool-section' },
          el('div', { className: 'rc-tool-sec-head' }, el('span', { text: '命令' }), copyBtn),
          el('pre', { className: 'rc-pre', text: cmd })
        )
      );
    }
  } else if (parsed && /^update_focus$/i.test(name)) {
    const focus = unwrapNestedString(String(parsed.focus || fallbackText || ''));
    if (focus) bodyNodes.push(el('div', { className: 'rc-tool-kv-note', text: focus }));
  } else if (parsed && /^update_steps$/i.test(name)) {
    const cl = parseChecklistSteps(parsed);
    if (cl) {
      bodyNodes.push(
        el(
          'div',
          { className: 'rc-checklist' },
          ...cl.items.map((item) => {
            const icon =
              item.status === 'done'
                ? '✓'
                : item.status === 'in_progress'
                  ? '●'
                  : item.status === 'failed'
                    ? '✕'
                    : item.status === 'skipped'
                      ? '–'
                      : '○';
            return el(
              'div',
              { className: 'rc-checklist-item', 'data-status': item.status },
              el('span', { className: 'rc-checklist-icon', text: icon }),
              el('span', { className: 'rc-checklist-text', text: item.title })
            );
          })
        )
      );
    }
  } else if (parsed && /^(?:read_file|view_file|edit_file|write_file|replace_file_content)$/i.test(name)) {
    const filePath = unwrapNestedString(String(parsed.Path || parsed.path || parsed.AbsolutePath || parsed.TargetFile || ''));
    const startLine = parsed.StartLine ?? parsed.startLine;
    const endLine = parsed.EndLine ?? parsed.endLine;
    if (filePath) {
      const rangeStr = startLine || endLine ? ` (L${startLine || 1}–${endLine || 'EOF'})` : '';
      bodyNodes.push(el('div', { className: 'rc-tool-kv-mono', text: `${filePath}${rangeStr}` }));
    }
    const targetSnippet = unwrapNestedString(String(parsed.Target || parsed.Replacement || parsed.Content || ''));
    if (targetSnippet) {
      bodyNodes.push(el('pre', { className: 'rc-pre', text: targetSnippet.slice(0, 1200) }));
    }
  } else if (parsed && /^invoke_subagent$/i.test(name)) {
    const role = unwrapNestedString(String(parsed.Role || parsed.TypeName || ''));
    const prompt = unwrapNestedString(String(parsed.Prompt || ''));
    if (role) bodyNodes.push(el('div', { className: 'rc-tool-kv-note', text: `子代理角色：${role}` }));
    if (prompt) bodyNodes.push(el('pre', { className: 'rc-pre', text: prompt.slice(0, 1600) }));
  } else if (parsed) {
    bodyNodes.push(el('pre', { className: 'rc-pre', text: JSON.stringify(parsed, null, 2) }));
  } else if (typeof rawArgs === 'string' && rawArgs.trim()) {
    bodyNodes.push(el('pre', { className: 'rc-pre', text: rawArgs }));
  }

  if (outText) {
    bodyNodes.push(
      el(
        'div',
        { className: 'rc-tool-section' },
        el('div', { className: 'rc-tool-sec-head' }, el('span', { text: '输出' })),
        el('pre', { className: 'rc-pre', text: outText })
      )
    );
  }
  return bodyNodes;
}

function buildToolDetailsRow(tc, fallbackText = '', { status = '', stepIdx = null, detailKey = '', cid = '' } = {}) {
  const name = tc?.name || tc?.toolName || 'tool';
  const preview = extractToolPreview(tc, fallbackText);
  const normSt = status ? normalizeStepStatus(status) : null;
  const isActive = normSt && (normSt.label === 'RUNNING' || normSt.label === 'QUEUED' || normSt.label === 'WAITING');
  const isError = normSt && normSt.label === 'ERROR';

  const summary = el(
    'summary',
    { className: 'rc-tool-row-sum' },
    isActive ? el('span', { className: 'rc-pulse rc-tool-pulse' }) : null,
    el('span', { className: 'rc-tool-row-name', text: name }),
    preview ? el('span', { className: 'rc-tool-row-preview', text: preview }) : null,
    isActive
      ? el('span', { className: 'rc-pill rc-tool-status-pill', 'data-tone': normSt.tone, text: normSt.label === 'RUNNING' ? '执行中' : normSt.label })
      : isError
        ? el('span', { className: 'rc-pill rc-tool-status-pill', 'data-tone': 'danger', text: '失败' })
        : null,
    stepIdx != null ? el('span', { className: 'rc-tool-step-idx', text: `#${stepIdx}` }) : null
  );

  return makeTrackedDetails(
    { className: `rc-tool-row${isActive ? ' is-running' : ''}` },
    detailKey,
    cid,
    summary,
    () => {
      const bodyNodes = buildFormattedToolBody(tc, fallbackText);
      return bodyNodes.length > 0
        ? el('div', { className: 'rc-details-body' }, ...bodyNodes)
        : el('div', { className: 'rc-details-body' }, el('span', { className: 'rc-convo-meta', text: '无更多参数输出' }));
    }
  );
}

function renderActivityGroup(stepsBatch, { hideThinkingProse = true, execById = null, planArgsById = null, cid = '', groupKey = '' } = {}) {
  const tools = [];
  const thinkingList = [];
  const seenIds = new Set();

  for (const step of stepsBatch) {
    if (!step) continue;
    const t = String(step.type || '');
    const stepTools = Array.isArray(step.toolCalls) ? step.toolCalls : [];
    if (stepTools.length > 0) {
      for (let ti = 0; ti < stepTools.length; ti++) {
        const tc = stepTools[ti];
        const tcId = String(tc?.id || '');
        if (tcId && seenIds.has(tcId)) continue;
        if (tcId) seenIds.add(tcId);

        let mergedTc = tc;
        let status = step.status || '';
        let stepIdx = step.idx ?? null;
        let fallbackText = stepTools.length === 1 ? step.text || '' : '';

        if ((t === 'PLANNER_RESPONSE' || t === '15') && tcId && execById?.has(tcId)) {
          const ex = execById.get(tcId);
          mergedTc = {
            ...tc,
            name: tc.name || ex.tc?.name || 'tool',
            args: hasUsefulArgs(tc.args) ? tc.args : hasUsefulArgs(ex.tc?.args) ? ex.tc.args : '',
            output: ex.tc?.output || tc.output || '',
          };
          status = ex.status || status;
          stepIdx = ex.stepIdx ?? stepIdx;
          fallbackText = ex.fallbackText || fallbackText;
        } else if (tcId && planArgsById?.has(tcId) && !hasUsefulArgs(tc.args)) {
          const pl = planArgsById.get(tcId);
          mergedTc = { ...tc, name: tc.name || pl.name || 'tool', args: pl.args };
        }
        tools.push({ tc: mergedTc, fallbackText, status, stepIdx, rowKey: `${groupKey}:t:${tcId || `${step.idx ?? 'x'}-${ti}`}` });
      }
    } else if ((t === 'TOOL_CALL' || t === 'GENERIC' || t === '132') && step.text) {
      tools.push({
        tc: { name: 'runCommand', args: step.text },
        fallbackText: step.text,
        status: step.status || '',
        stepIdx: step.idx ?? null,
        rowKey: `${groupKey}:raw:${step.idx ?? 'x'}`,
      });
    }
    if (!hideThinkingProse && step.thinking && String(step.thinking).trim()) {
      thinkingList.push(String(step.thinking).trim());
    }
  }

  if (tools.length === 0 && thinkingList.length === 0) {
    return null;
  }

  const runningCount = tools.filter((it) => {
    const st = normalizeStepStatus(it.status).label;
    return st === 'RUNNING' || st === 'QUEUED' || st === 'WAITING';
  }).length;

  let summaryText = '';
  if (tools.length > 0) {
    const cats = [];
    const seen = new Set();
    for (const item of tools) {
      const cat = humanizeToolCategory(item.tc?.name || item.tc?.toolName);
      if (!seen.has(cat)) {
        seen.add(cat);
        cats.push(cat);
      }
    }
    const verb = runningCount > 0 ? '正在执行' : '已执行';
    if (tools.length === 1) {
      const preview = extractToolPreview(tools[0].tc, tools[0].fallbackText);
      summaryText = preview ? `${verb} ${cats[0]} · ${preview}` : `${verb} 1 项操作 · ${cats[0]}`;
    } else {
      const catSummary = cats.slice(0, 3).join('、') + (cats.length > 3 ? ' 等' : '');
      summaryText = `${verb} ${tools.length} 项操作 · ${catSummary}`;
    }
  } else {
    const totalChars = thinkingList.reduce((acc, s) => acc + s.length, 0);
    summaryText = `思考过程 (${totalChars} 字)`;
  }

  const body = el('div', { className: 'rc-activity-body' });
  for (const t of thinkingList) {
    body.appendChild(el('pre', { className: 'rc-pre rc-activity-thinking', text: t }));
  }
  for (const item of tools) {
    body.appendChild(
      buildToolDetailsRow(item.tc, item.fallbackText, {
        status: item.status,
        stepIdx: item.stepIdx,
        detailKey: item.rowKey,
        cid,
      })
    );
  }

  return makeTrackedDetails(
    { className: `rc-activity-group${runningCount > 0 ? ' is-running' : ''}` },
    groupKey,
    cid,
    el(
      'summary',
      { className: 'rc-activity-summary' },
      runningCount > 0 ? el('span', { className: 'rc-pulse rc-tool-pulse' }) : null,
      el('span', { text: summaryText }),
      runningCount > 0 ? el('span', { className: 'rc-pill rc-tool-status-pill', 'data-tone': 'info', text: `${runningCount} 运行中` }) : null
    ),
    body
  );
}

function collectLiveExecutionState({ steps, snap = null, execById, planArgsById, state, convo, cid }) {
  const runningTasks = [];
  const seenTaskKeys = new Set();
  let latestFocus = '';
  let latestChecklist = null;
  const authoritativeActiveSet = Array.isArray(snap?.activeStepIndices)
    ? new Set(snap.activeStepIndices.map((n) => Number(n)).filter((n) => Number.isInteger(n)))
    : null;
  const scanSteps = Array.isArray(steps) ? steps.slice() : [];
  if (Array.isArray(snap?.activeOlderTasks) && snap.activeOlderTasks.length > 0) {
    const existingIdxs = new Set(scanSteps.map((s) => s?.idx).filter((n) => Number.isInteger(n)));
    for (const older of snap.activeOlderTasks) {
      if (older && Number.isInteger(older.idx) && !existingIdxs.has(older.idx)) {
        scanSteps.unshift(older);
      }
    }
  }

  for (const step of scanSteps) {
      if (!step) continue;
      const t = String(step.type || '');
      const stepSt = normalizeStepStatus(step.status).label;
      const isAuthoritativelyActive =
        !authoritativeActiveSet || !Number.isInteger(step.idx) || authoritativeActiveSet.has(step.idx);
      const tcs = Array.isArray(step.toolCalls) ? step.toolCalls : [];

      for (let ti = 0; ti < tcs.length; ti++) {
        const tc = tcs[ti];
        const name = String(tc?.name || tc?.toolName || '').trim();
        const tcId = String(tc?.id || '');
        const mergedArgs = hasUsefulArgs(tc?.args) ? tc.args : (tcId && planArgsById.get(tcId)?.args) || '';
        const parsed = parseToolArgsObject(mergedArgs);

        if (/^update_focus$/i.test(name) && parsed?.focus) {
          const f = unwrapNestedString(String(parsed.focus));
          if (f) latestFocus = f;
        }
        if (/^update_steps$/i.test(name) && parsed) {
          const cl = parseChecklistSteps(parsed);
          if (cl) latestChecklist = cl;
        }

        if (isAuthoritativelyActive && (t === 'TOOL_CALL' || t === 'GENERIC' || t === '132') && (stepSt === 'RUNNING' || stepSt === 'QUEUED')) {
          const dedupKey = tcId || `step:${step.idx}:${ti}`;
          if (!seenTaskKeys.has(dedupKey)) {
            seenTaskKeys.add(dedupKey);
            runningTasks.push({
              key: dedupKey,
              stepIdx: step.idx,
              status: step.status,
              createdAt: step.createdAt || '',
              tc: { ...tc, name: name || 'tool', args: mergedArgs },
              fallbackText: tcs.length === 1 ? step.text || '' : '',
            });
          }
        }
      }

      if (isAuthoritativelyActive && tcs.length === 0 && (t === 'TOOL_CALL' || t === 'GENERIC' || t === '132') && (stepSt === 'RUNNING' || stepSt === 'QUEUED')) {
        const dedupKey = `raw:${step.idx}`;
        if (!seenTaskKeys.has(dedupKey)) {
          seenTaskKeys.add(dedupKey);
          runningTasks.push({
            key: dedupKey,
            stepIdx: step.idx,
            status: step.status,
            createdAt: step.createdAt || '',
            tc: { name: 'runCommand', args: step.text || '' },
            fallbackText: step.text || '',
          });
        }
      }
  }

  const runningSubagents = [];
  const seenSubIds = new Set();
  if (Array.isArray(convo?.runningSubagents)) {
    for (const sub of convo.runningSubagents) {
      if (sub?.id && !seenSubIds.has(sub.id)) {
        seenSubIds.add(sub.id);
        runningSubagents.push(sub);
      }
    }
  }
  if (Array.isArray(state?.conversations)) {
    for (const c of state.conversations) {
      if (c && c.parentConversationId === cid && isRunningStatus(c.status) && !seenSubIds.has(c.id)) {
        seenSubIds.add(c.id);
        runningSubagents.push({
          id: c.id,
          title: c.title || c.summary || c.id.slice(0, 8),
          status: c.status,
          stepCount: c.stepCount || 0,
        });
      }
    }
  }

  return { runningTasks, runningSubagents, latestFocus, latestChecklist };
}

function renderLiveExecutionPanel({
  cid,
  isLiveRunning,
  backgroundRunning = false,
  lastToolCategory,
  runningTasks,
  runningSubagents,
  latestFocus,
  latestChecklist,
  onSelectConversation,
}) {
  const activeCount = runningTasks.length + runningSubagents.length;
  const hasChecklist = Boolean(latestChecklist && latestChecklist.items.length > 0);
  const hasDetails = activeCount > 0 || Boolean(latestFocus) || hasChecklist;
  if (!isLiveRunning && !backgroundRunning && activeCount === 0) return null;

  let headline = '';
  if (!isLiveRunning && (activeCount > 0 || backgroundRunning)) {
    headline = activeCount > 0 ? `后台运行中 · ${activeCount} 个任务` : '后台任务运行中';
  } else if (activeCount > 0) {
    headline = `正在执行 ${activeCount} 个任务`;
  } else if (lastToolCategory) {
    headline = `正在执行中 · ${lastToolCategory}`;
  } else {
    headline = '正在执行中，等待宿主返回步骤…';
  }

  const subHint = latestFocus
    ? latestFocus
    : hasChecklist
      ? `进度 ${latestChecklist.done}/${latestChecklist.total}`
      : '';

  if (!hasDetails) {
    return el(
      'div',
      { className: 'rc-live-status-row' },
      el('span', { className: 'rc-pulse' }),
      el('span', { className: 'rc-live-status-text', text: headline })
    );
  }

  const body = el('div', { className: 'rc-live-tasks-body' });

  if (latestFocus) {
    body.appendChild(
      el(
        'div',
        { className: 'rc-live-focus-row' },
        el('span', { className: 'rc-live-focus-label', text: '当前焦点' }),
        el('span', { className: 'rc-live-focus-text', text: latestFocus })
      )
    );
  }

  if (runningTasks.length > 0) {
    const taskListEl = el('div', { className: 'rc-live-task-list' });
    for (const task of runningTasks) {
      const cat = humanizeToolCategory(task.tc?.name);
      const preview = extractToolPreview(task.tc, task.fallbackText) || task.tc?.name || '执行中';
      const taskKey = `live-task:${task.key}`;
      taskListEl.appendChild(
        makeTrackedDetails(
          { className: 'rc-live-task-item' },
          taskKey,
          cid,
          el(
            'summary',
            { className: 'rc-live-task-sum' },
            el('span', { className: 'rc-pulse rc-tool-pulse' }),
            el('span', { className: 'rc-pill rc-live-task-cat', 'data-tone': 'info', text: cat }),
            el('span', { className: 'rc-live-task-title', text: preview }),
            task.stepIdx != null ? el('span', { className: 'rc-tool-step-idx', text: `#${task.stepIdx}` }) : null,
            task.createdAt ? el('span', { className: 'rc-step-time', text: formatTime(task.createdAt) }) : null
          ),
          () => {
            const detailNodes = buildFormattedToolBody(task.tc, task.fallbackText);
            return el(
              'div',
              { className: 'rc-live-task-detail' },
              ...(detailNodes.length > 0
                ? detailNodes
                : [el('span', { className: 'rc-convo-meta', text: '任务正在后台运行，等待输出…' })])
            );
          }
        )
      );
    }
    body.appendChild(taskListEl);
  }

  if (runningSubagents.length > 0) {
    const subWrap = el('div', { className: 'rc-live-sub-list' });
    for (const sub of runningSubagents) {
      subWrap.appendChild(
        el(
          'div',
          { className: 'rc-live-sub-row' },
          el('span', { className: 'rc-pulse rc-tool-pulse' }),
          el('span', { className: 'rc-pill', 'data-tone': 'info', text: '子代理' }),
          el('span', { className: 'rc-live-task-title', text: sub.title || sub.id.slice(0, 8) }),
          el('span', { className: 'rc-convo-meta', text: `${sub.stepCount ?? 0} 步` }),
          el('button', {
            type: 'button',
            className: 'rc-btn is-sm',
            text: '跟踪',
            onClick: () => onSelectConversation?.(sub.id),
          })
        )
      );
    }
    body.appendChild(subWrap);
  }

  if (hasChecklist) {
    body.appendChild(
      el(
        'div',
        { className: 'rc-live-checklist-wrap' },
        el(
          'div',
          { className: 'rc-live-checklist-head' },
          el('span', { text: '执行进度清单' }),
          el('span', { className: 'rc-pill', 'data-tone': 'info', text: `${latestChecklist.done}/${latestChecklist.total}` })
        ),
        el(
          'div',
          { className: 'rc-checklist' },
          ...latestChecklist.items.map((item) => {
            const icon =
              item.status === 'done'
                ? '✓'
                : item.status === 'in_progress'
                  ? '●'
                  : item.status === 'failed'
                    ? '✕'
                    : item.status === 'skipped'
                      ? '–'
                      : '○';
            return el(
              'div',
              { className: 'rc-checklist-item', 'data-status': item.status },
              el('span', { className: 'rc-checklist-icon', text: icon }),
              el('span', { className: 'rc-checklist-text', text: item.title })
            );
          })
        )
      )
    );
  }

  return makeTrackedDetails(
    { className: 'rc-live-tasks-panel' },
    'live-tasks-panel',
    cid,
    el(
      'summary',
      { className: 'rc-live-tasks-summary' },
      el(
        'span',
        { className: 'rc-live-tasks-sum-left' },
        el('span', { className: 'rc-pulse' }),
        el('span', { className: 'rc-live-tasks-headline', text: headline }),
        subHint ? el('span', { className: 'rc-live-tasks-sub', text: subHint }) : null
      ),
      el(
        'span',
        { className: 'rc-live-tasks-sum-right' },
        activeCount > 0
          ? el('span', { className: 'rc-pill', 'data-tone': 'info', text: `${activeCount} 项详情` })
          : el('span', { className: 'rc-live-tasks-toggle-hint', text: '详情' }),
        el('span', { className: 'rc-live-tasks-chevron', text: '▸' })
      )
    ),
    body
  );
}

export function renderStepCard(
  step,
  { hideThinkingProse = false, compact = false, onOpenArtifact = null, onDownloadFile = null, cid = '', execById = null, planArgsById = null } = {}
) {
  const typeStr = String(step.type || 'STEP');
  const statusInfo = normalizeStepStatus(step.status);

  let roleLabel = typeStr;
  let roleAttr = 'system';
  if (typeStr === 'USER_INPUT' || typeStr === '14') {
    roleLabel = '用户';
    roleAttr = 'user';
  } else if (typeStr === 'PLANNER_RESPONSE' || typeStr === '15') {
    roleLabel = '助手';
    roleAttr = 'assistant';
  } else if (typeStr === 'TOOL_CALL' || typeStr === 'GENERIC' || typeStr === '132') {
    roleLabel = '工具调用';
    roleAttr = 'tool';
  } else if (typeStr === 'ERROR_MESSAGE' || typeStr === '17') {
    roleLabel = '错误';
    roleAttr = 'error';
  } else if (typeStr === 'CHECKPOINT' || typeStr === '23') {
    roleLabel = '上下文已压缩';
    roleAttr = 'checkpoint';
  } else if (typeStr === 'SYSTEM_MESSAGE' || typeStr === '101') {
    roleLabel = '系统';
    roleAttr = 'system';
  }

  if (roleAttr === 'checkpoint' && compact) {
    return el(
      'div',
      { className: 'rc-checkpoint-divider', 'data-type': typeStr, 'data-role': 'checkpoint' },
      el('span', { className: 'rc-checkpoint-label', text: '上下文已压缩 (/compact)' })
    );
  }

  if (roleAttr === 'user' && compact && String(step.text || '').startsWith(SILENT_RESUME_SENTINEL)) {
    return el(
      'div',
      { className: 'rc-checkpoint-divider', 'data-type': typeStr, 'data-role': 'user' },
      el('span', { className: 'rc-checkpoint-label', text: '已触发静默续跑' })
    );
  }

  const isDoneStep = statusInfo.label === 'DONE';
  const hasVisibleErrorBody = Boolean(
    String(step.text || '').trim() ||
      step.error ||
      (step.thinking && !hideThinkingProse) ||
      (Array.isArray(step.toolCalls) && step.toolCalls.length > 0) ||
      step.mediaCount > 0
  );
  const isCompactEmptyError = compact && roleAttr === 'error' && !hasVisibleErrorBody;
  const card = el('article', {
    className: 'rc-step',
    'data-type': typeStr,
    'data-role': roleAttr,
    ...(compact ? { 'data-compact': 'true' } : {}),
    ...(isCompactEmptyError ? { 'data-empty': 'true' } : {}),
  });

  const useCompactChatBubble = compact && (roleAttr === 'user' || roleAttr === 'assistant');

  if (!useCompactChatBubble) {
    card.appendChild(
      el(
        'div',
        { className: 'rc-step-head' },
        el('span', { className: 'rc-step-role', text: `${roleLabel} #${step.idx ?? '?'}` }),
        el(
          'div',
          { className: 'rc-dock-group' },
          step.createdAt ? el('span', { className: 'rc-step-time', text: formatTime(step.createdAt) }) : null,
          !isDoneStep || !compact
            ? el('span', {
                className: `rc-pill rc-step-status-pill${isDoneStep ? ' is-done' : ''}`,
                'data-tone': statusInfo.tone,
                text: statusInfo.label,
              })
            : null
        )
      )
    );
  }

  if (step.thinking && !hideThinkingProse) {
    const thinkingText = String(step.thinking);
    card.appendChild(
      makeTrackedDetails(
        { className: compact ? 'rc-activity-group' : 'rc-details' },
        `think:${step.idx ?? 'x'}`,
        cid,
        el('summary', {
          className: compact ? 'rc-activity-summary' : undefined,
          text: compact ? `思考过程 (${thinkingText.length} 字)` : `Thinking 思考过程 (${thinkingText.length} 字符，点击展开)`,
        }),
        el(
          'div',
          { className: compact ? 'rc-activity-body' : 'rc-details-body' },
          el('pre', { className: 'rc-pre', text: thinkingText })
        )
      )
    );
  }

  if (compact && roleAttr === 'assistant' && Array.isArray(step.toolCalls) && step.toolCalls.length > 0) {
    const inlineGroup = renderActivityGroup([{ ...step, thinking: '' }], {
      hideThinkingProse: true,
      execById,
      planArgsById,
      cid,
      groupKey: `inline:${step.idx ?? 'x'}`,
    });
    if (inlineGroup) card.appendChild(inlineGroup);
  }

  if (step.mediaCount > 0) {
    const namesHint = Array.isArray(step.mediaNames) && step.mediaNames.length > 0 ? step.mediaNames.join(', ') : '';
    card.appendChild(
      el('div', {
        className: 'rc-step-media-badge',
        ...(namesHint ? { title: namesHint } : {}),
        text: `🖼 附带 ${step.mediaCount} 张图片`,
      })
    );
  }

  if (step.text) {
    const mdOpts = onOpenArtifact || onDownloadFile ? { onOpenArtifact, onDownloadFile } : null;
    card.appendChild(renderSafeMarkdown(String(step.text), mdOpts));
  }

  if ((!compact || roleAttr !== 'assistant') && Array.isArray(step.toolCalls) && step.toolCalls.length > 0) {
    for (const tc of step.toolCalls) {
      card.appendChild(buildToolDetailsRow(tc));
    }
  }

  if (step.error) {
    const errText = typeof step.error === 'string' ? step.error : JSON.stringify(step.error, null, 2);
    card.appendChild(el('pre', { className: 'rc-pre', text: errText }));
  }

  const showAssistantCopy =
    useCompactChatBubble && roleAttr === 'assistant' && Boolean(String(step.text || '').trim());
  if (useCompactChatBubble && (step.createdAt || !isDoneStep || showAssistantCopy)) {
    const copyReplyBtn = showAssistantCopy
      ? el('button', {
          type: 'button',
          className: 'rc-step-copy',
          title: '复制整条回复',
          text: '复制',
          onClick: () => copyTextWithFeedback(copyReplyBtn, String(step.text)),
        })
      : null;
    card.appendChild(
      el(
        'div',
        { className: 'rc-step-foot' },
        copyReplyBtn,
        !isDoneStep
          ? el('span', {
              className: 'rc-pill rc-step-status-pill',
              'data-tone': statusInfo.tone,
              text: statusInfo.label,
            })
          : null,
        step.createdAt ? el('span', { className: 'rc-step-time', text: formatTime(step.createdAt) }) : null
      )
    );
  }

  return card;
}

const askQuestionDrafts = new Map(); // key -> Array<{ selectedIds: Set<string>, writeIn: string }>

function getAskQuestionDraft(draftKey, count) {
  let arr = askQuestionDrafts.get(draftKey);
  if (!Array.isArray(arr) || arr.length !== count) {
    arr = Array.from({ length: count }, () => ({ selectedIds: new Set(), writeIn: '' }));
    askQuestionDrafts.set(draftKey, arr);
    if (askQuestionDrafts.size > 24) {
      const oldest = askQuestionDrafts.keys().next().value;
      if (oldest !== undefined) askQuestionDrafts.delete(oldest);
    }
  }
  return arr;
}

function renderAskQuestionCard(w, { canWrite = false, hostAttached = false, isBusy = false, onApprove = null } = {}) {
  const hash = String(w.waitingStepHash || '');
  const questions = Array.isArray(w.questions) ? w.questions : [];
  const draftKey = hash || `step:${w.stepIndex ?? 0}:${questions.length}`;
  const draft = getAskQuestionDraft(draftKey, questions.length);
  const interactive = Boolean(canWrite && hostAttached && !isBusy && hash);

  const buildAnswersPayload = () =>
    questions.map((q, idx) => {
      const d = draft[idx] || { selectedIds: new Set(), writeIn: '' };
      const selIds = Array.from(d.selectedIds);
      const writeIn = !q.isMultiSelect && selIds.length > 0 ? '' : String(d.writeIn || '').trim();
      const skipped = selIds.length === 0 && !writeIn;
      return {
        selectedOptionIds: skipped ? [] : selIds,
        writeInResponse: skipped ? '' : writeIn,
        skipped,
      };
    });

  const hasAnyAnswer = () =>
    draft.some((d) => (d.selectedIds && d.selectedIds.size > 0) || Boolean(String(d.writeIn || '').trim()));

  const submitBtn = el('button', {
    type: 'button',
    className: 'rc-btn is-sm is-primary rc-ask-submit',
    disabled: !interactive || !hasAnyAnswer(),
    text: isBusy ? '提交中…' : '提交回答',
    onClick: () => {
      if (!interactive || !hasAnyAnswer()) return;
      onApprove?.(w, 'answer_question', { answers: buildAnswersPayload() });
    },
  });

  const cancelBtn = el('button', {
    type: 'button',
    className: 'rc-btn is-sm',
    disabled: !interactive,
    text: '取消',
    onClick: () => {
      if (!interactive) return;
      onApprove?.(w, 'cancel_question');
    },
  });

  const syncSubmitState = () => {
    submitBtn.disabled = !interactive || !hasAnyAnswer();
  };

  const questionNodes = questions.map((q, qIdx) => {
    const qDraft = draft[qIdx];
    const optButtons = [];
    const writeInInput = el('input', {
      type: 'text',
      className: 'rc-ask-writein',
      placeholder: '其他（输入自定义回答…）',
      value: qDraft.writeIn || '',
      disabled: !interactive,
      onInput: (ev) => {
        const val = String(ev.target.value || '');
        qDraft.writeIn = val;
        if (!q.isMultiSelect && val.trim()) {
          qDraft.selectedIds.clear();
          for (const b of optButtons) {
            b.classList.remove('is-selected');
            b.setAttribute('aria-pressed', 'false');
          }
        }
        syncSubmitState();
      },
    });

    const opts = Array.isArray(q.options) ? q.options : [];
    for (const opt of opts) {
      const optId = String(opt.id || '');
      const rawText = String(opt.text || '');
      const isRec = /^\(Recommended\)\s*/i.test(rawText);
      const displayText = isRec ? rawText.replace(/^\(Recommended\)\s*/i, '') : rawText;
      const selected = qDraft.selectedIds.has(optId);
      const btn = el(
        'button',
        {
          type: 'button',
          className: `rc-ask-option${selected ? ' is-selected' : ''}`,
          'data-option-id': optId,
          'aria-pressed': selected ? 'true' : 'false',
          disabled: !interactive,
          onClick: () => {
            if (!interactive) return;
            if (q.isMultiSelect) {
              if (qDraft.selectedIds.has(optId)) qDraft.selectedIds.delete(optId);
              else qDraft.selectedIds.add(optId);
              const nowSel = qDraft.selectedIds.has(optId);
              btn.classList.toggle('is-selected', nowSel);
              btn.setAttribute('aria-pressed', nowSel ? 'true' : 'false');
            } else {
              qDraft.selectedIds.clear();
              qDraft.selectedIds.add(optId);
              qDraft.writeIn = '';
              writeInInput.value = '';
              for (const b of optButtons) {
                const match = b === btn;
                b.classList.toggle('is-selected', match);
                b.setAttribute('aria-pressed', match ? 'true' : 'false');
              }
            }
            syncSubmitState();
          },
        },
        el('span', { className: `rc-ask-indicator${q.isMultiSelect ? ' is-multi' : ''}` }),
        el(
          'span',
          { className: 'rc-ask-option-text' },
          isRec ? el('span', { className: 'rc-ask-rec-badge', text: '推荐' }) : null,
          displayText
        )
      );
      optButtons.push(btn);
    }

    return el(
      'div',
      { className: 'rc-ask-q' },
      el(
        'div',
        { className: 'rc-ask-q-head' },
        el('span', { className: 'rc-ask-q-title', text: `${questions.length > 1 ? `${qIdx + 1}. ` : ''}${q.question}` }),
        el('span', {
          className: 'rc-pill',
          'data-tone': q.isMultiSelect ? 'info' : 'neutral',
          text: q.isMultiSelect ? '多选' : '单选',
        })
      ),
      el('div', { className: 'rc-ask-options' }, ...optButtons),
      writeInInput
    );
  });

  let footerEl;
  if (!canWrite) {
    footerEl = el('div', {
      className: 'rc-convo-meta',
      text: '只读观察模式 (observe)：如需直接在手机端选择提交，请在电脑桌面端将此设备升为协作 (steer)。',
    });
  } else if (!hostAttached) {
    footerEl = el('div', { className: 'rc-convo-meta', text: '宿主离线，暂无法提交回答' });
  } else {
    footerEl = el('div', { className: 'rc-waiting-actions' }, submitBtn, cancelBtn);
  }

  return el(
    'div',
    { className: 'rc-waiting-card rc-ask-card', 'data-waiting-hash': hash },
    el(
      'div',
      { className: 'rc-waiting-head' },
      el('span', { text: `❓ 请选择方案（${questions.length} 题）` }),
      el('span', { className: 'rc-pill', 'data-tone': 'info', text: `step #${w.stepIndex ?? '?'}` })
    ),
    ...questionNodes,
    footerEl
  );
}

export function renderWaitingCards(
  waitingSteps,
  { canWrite = false, hostAttached = false, busyHash = '', onApprove = null } = {}
) {
  if (!Array.isArray(waitingSteps) || waitingSteps.length === 0) return [];
  return waitingSteps.map((w) => {
    const hash = String(w.waitingStepHash || '');
    const isBusy = Boolean(busyHash && hash && busyHash === hash);
    if (w.interactionCase === 'askQuestion' && Array.isArray(w.questions) && w.questions.length > 0) {
      return renderAskQuestionCard(w, { canWrite, hostAttached, isBusy, onApprove });
    }
    const isPermission = !w.interactionCase || w.interactionCase === 'permission';

    let footerEl;
    if (!canWrite) {
      footerEl = el('div', {
        className: 'rc-convo-meta',
        text: `只读观察模式 (observe)：请在电脑桌面端点击 Allow Once / Deny，或在「AGY Studio 设置 → 远程控制」中一键升为协作 (steer) / 重新配对${hash ? ` · hash:${hash.slice(0, 8)}` : ''}`,
      });
    } else if (!isPermission) {
      footerEl = el('div', {
        className: 'rc-convo-meta',
        text: `该交互类型 (${w.interactionCase}) 暂请在桌面端完成${hash ? ` · hash:${hash.slice(0, 8)}` : ''}`,
      });
    } else if (!hostAttached) {
      footerEl = el(
        'div',
        { className: 'rc-waiting-actions' },
        el('button', { type: 'button', className: 'rc-btn is-sm is-primary', disabled: true, text: '仅本次允许 (Allow Once)' }),
        el('button', { type: 'button', className: 'rc-btn is-sm is-danger', disabled: true, text: '拒绝 (Deny)' }),
        el('span', { className: 'rc-convo-meta', text: '宿主离线，无法提交审批' })
      );
    } else {
      footerEl = el(
        'div',
        { className: 'rc-waiting-actions' },
        el('button', {
          type: 'button',
          className: 'rc-btn is-sm is-primary',
          disabled: isBusy || !hash,
          text: isBusy ? '提交中…' : '仅本次允许 (Allow Once)',
          onClick: () => onApprove?.(w, 'allow_once'),
        }),
        el('button', {
          type: 'button',
          className: 'rc-btn is-sm is-danger',
          disabled: isBusy || !hash,
          text: '拒绝 (Deny)',
          onClick: () => onApprove?.(w, 'deny'),
        }),
        hash ? el('span', { className: 'rc-mono', text: `hash:${hash.slice(0, 8)}` }) : null
      );
    }

    return el(
      'div',
      { className: 'rc-waiting-card' },
      el(
        'div',
        { className: 'rc-waiting-head' },
        el('span', { text: `⏳ 等待审批 · ${w.toolName || w.interactionCase || '操作确认'}` }),
        el('span', {
          className: 'rc-pill',
          'data-tone': 'warn',
          text: `step #${w.stepIndex ?? '?'}`,
        })
      ),
      w.commandLine ? el('pre', { className: 'rc-pre', text: String(w.commandLine) }) : null,
      w.action ? el('div', { className: 'rc-mono', text: `动作: ${w.action}` }) : null,
      footerEl
    );
  });
}

function isErrorStep(step) {
  const t = String(step?.type || '');
  return t === 'ERROR_MESSAGE' || t === '17';
}

function extractErrorStepText(step) {
  if (!step || typeof step !== 'object') return '';
  const direct = String(step.text || '').trim();
  if (direct) return direct;
  const e = step.error;
  if (!e) return '';
  if (typeof e === 'string') return e.trim();
  return String(
    e.userErrorMessage || e.shortError || e.fullError || e.message || JSON.stringify(e, null, 2) || ''
  ).trim();
}

function summarizeErrorReason(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return { summary: '', attempt: '' };
  const firstLine = s.split(/\r?\n/).find((l) => l.trim())?.trim() || s;
  const attMatch = /\battempt\s+(\d+)\b/i.exec(firstLine);
  const attempt = attMatch ? `第 ${attMatch[1]} 次` : '';
  let clean = firstLine
    .replace(/^API error(?:\s*\(attempt\s+\d+\))?\s*:\s*/i, '')
    .replace(/Post\s+"https?:\/\/[^"]+"\s*:\s*/i, '')
    .replace(/request failed\s*:\s*/i, '')
    .trim();
  if (!clean) clean = firstLine;
  if (clean.length > 68) clean = `${clean.slice(0, 67)}…`;
  return { summary: clean, attempt };
}

function renderErrorGroup(errBatch, { cid = '', groupKey = '' } = {}) {
  const count = errBatch.length;
  const latest = errBatch[count - 1] || {};
  const first = errBatch[0] || {};
  const latestRaw = extractErrorStepText(latest) || errBatch.map(extractErrorStepText).find(Boolean) || '';
  const { summary, attempt } = summarizeErrorReason(latestRaw);
  const firstIdx = first?.idx;
  const lastIdx = latest?.idx;
  const idxSpan =
    firstIdx != null
      ? lastIdx != null && lastIdx !== firstIdx
        ? `#${firstIdx}–${lastIdx}`
        : `#${firstIdx}`
      : '';
  const tFirst = formatTime(first.createdAt);
  const tLast = formatTime(latest.createdAt);
  const timeSpan =
    tFirst && tLast && tFirst !== tLast
      ? `${tFirst}–${tLast.slice(-2)}`
      : tLast || tFirst || '';

  const fallbackSummary = idxSpan ? `详情不可用（${idxSpan}）` : '详情不可用';
  const headlineSummary = summary || fallbackSummary;
  const headline =
    count > 1
      ? `⚠ API 错误 ×${count} · ${headlineSummary}`
      : `⚠ API 错误 · ${headlineSummary}`;

  return makeTrackedDetails(
    { className: 'rc-error-group' },
    groupKey || `err:${firstIdx ?? 'x'}`,
    cid,
    el(
      'summary',
      { className: 'rc-error-group-sum' },
      el(
        'span',
        { className: 'rc-error-sum-main' },
        el('span', { className: 'rc-error-sum-text', text: headline }),
        attempt ? el('span', { className: 'rc-pill rc-error-attempt', 'data-tone': 'danger', text: attempt }) : null
      ),
      el(
        'span',
        { className: 'rc-error-sum-meta' },
        timeSpan ? el('span', { className: 'rc-error-sum-time', text: timeSpan }) : null,
        el('span', { className: 'rc-error-chevron', text: '▸' })
      )
    ),
    () => {
      const body = el('div', { className: 'rc-error-group-body' });
      for (const s of errBatch) {
        const ts = formatTime(s?.createdAt);
        const raw = extractErrorStepText(s) || '（错误详情未记录，无可用堆栈或消息文本）';
        body.appendChild(
          el('div', { className: 'rc-error-entry' },
            el('div', { className: 'rc-error-entry-meta' }, el('span', { text: `#${s?.idx ?? '?'}` }), ts ? el('span', { text: ts }) : null),
            el('pre', { className: 'rc-pre', text: raw })
          )
        );
      }
      return body;
    }
  );
}

export function renderDetailTimeline({
  state,
  refs,
  onSelectConversation,
  onApprove = null,
  onOpenArtifact = null,
  onDownloadFile = null,
  onOpenGitDiff = null,
  onLoadOlder = null,
  loadingOlder = false,
  onTapConnStatus = null,
}) {
  const cid = state.selectedId;
  const convo = findConversationMeta(state, cid);
  const snap = cid ? state.snapshots.get(cid) : null;
  const streamEntry = cid ? state.streams.get(cid) : null;
  const streamText =
    typeof streamEntry === 'string'
      ? streamEntry
      : streamEntry?.text ?? streamEntry?.streamingText ?? snap?.streamingText ?? '';
  const streamThinking = typeof streamEntry === 'object' && streamEntry ? streamEntry.thinkingText || '' : '';

  if (!cid) {
    refs.detailTitle.textContent = '请选择一个会话';
    clearNode(refs.detailSub);
    clearNode(refs.timeline);
    refs.timeline.appendChild(
      el(
        'div',
        { className: 'rc-empty rc-empty-card' },
        el('div', { className: 'rc-empty-title', text: 'AGY Studio Remote 工作台' }),
        el('div', { text: '从左侧选择一个会话以查看消息时间线、工具调用与实时流。' }),
        el(
          'div',
          { className: 'rc-empty-shortcuts rc-desktop-only' },
          el('span', { className: 'rc-kbd-hint' }, el('kbd', { className: 'rc-kbd', text: '⌘K' }), '搜索会话'),
          el('span', { className: 'rc-kbd-hint' }, el('kbd', { className: 'rc-kbd', text: '⌘B' }), '切换侧栏'),
          el('span', { className: 'rc-kbd-hint' }, el('kbd', { className: 'rc-kbd', text: '⌘.' }), '切换概览')
        )
      )
    );
    return;
  }

  refs.detailTitle.textContent = convo?.title || convo?.summary || cid;
  clearNode(refs.detailSub);
  const turnActive = isConversationTurnActive(convo, snap, streamEntry);
  const bgActive = !turnActive && hasBackgroundTasks(convo, snap);
  const runInfo = bgActive ? { label: '后台任务', tone: 'info' } : normalizeRunStatus(snap?.status ?? convo?.status);
  const wtMeta = state.studioOverview?.worktreeByCid?.[cid] || null;
  const connBadge = (() => {
    if (state.wsStatus === 'connected' && state.hostAttached) return { tone: 'ok', text: '在线' };
    if (state.wsStatus === 'connected' && !state.hostAttached) return { tone: 'warn', text: '仅历史' };
    if (state.wsStatus === 'connecting' || state.wsStatus === 'reconnecting') return { tone: 'warn', text: '重连中' };
    return { tone: 'danger', text: '离线' };
  })();
  appendNodes(
    refs.detailSub,
    el('span', { className: 'rc-pill', 'data-tone': runInfo.tone, text: runInfo.label }),
    el('button', {
      type: 'button',
      className: 'rc-pill rc-detail-conn-pill rc-mobile-only',
      'data-tone': connBadge.tone,
      title: '连接与宿主状态',
      text: connBadge.text,
      onClick: (ev) => onTapConnStatus?.(ev),
    }),
    el('span', { className: 'rc-mono rc-detail-cid', text: cid.slice(0, 13) }),
    wtMeta?.branch
      ? onOpenGitDiff
        ? el('button', {
            type: 'button',
            className: 'rc-pill rc-branch-pill is-clickable',
            'data-tone': 'info',
            title: '查看当前分支 Git 变更与 Diff',
            text: `⎇ ${wtMeta.branch}`,
            onClick: () => onOpenGitDiff({ cascadeId: cid, projectId: wtMeta?.projectId || '' }),
          })
        : el('span', { className: 'rc-pill rc-branch-pill', 'data-tone': 'info', text: `⎇ ${wtMeta.branch}` })
      : null,
    snap?.source ? el('span', { className: 'rc-detail-source', text: `来源: ${snap.source}` }) : null
  );

  const prevCid = refs.timeline.getAttribute('data-rendered-cid');
  const prevScrollTop = prevCid === cid ? refs.timeline.scrollTop : 0;
  if (prevCid === cid) {
    captureOpenDetailsFromDom(refs.timeline, cid);
  }
  const wasNearBottom =
    prevCid !== cid ||
    refs.timeline.scrollHeight - refs.timeline.scrollTop - refs.timeline.clientHeight < 110;

  const activeEl = refs.timeline.ownerDocument?.activeElement || null;
  if (
    activeEl &&
    activeEl.classList?.contains('rc-ask-writein') &&
    refs.timeline.contains(activeEl) &&
    prevCid === cid
  ) {
    return;
  }
  refs.timeline.setAttribute('data-rendered-cid', cid);
  clearNode(refs.timeline);

  if (state.snapshotLoading && !snap) {
    refs.timeline.appendChild(buildTimelineLoadingSkeleton());
    return;
  }

  if (state.snapshotError && !snap) {
    refs.timeline.appendChild(el('div', { className: 'rc-error-banner', text: state.snapshotError }));
    return;
  }

  const role = state.identity?.role || 'observe';
  const canWrite = role === 'steer' || role === 'admin';
  const waiting = snap?.waitingSteps?.length ? snap.waitingSteps : convo?.waitingSteps || [];
  const subWaitingList = Array.isArray(convo?.waitingSubagents) ? convo.waitingSubagents : [];

  const studioPrefs = state.studioOverview?.studioPrefs || state.modelCatalog?.studioPrefs || {};
  const hideThinkingProse = studioPrefs.hideThinkingProse !== false;

  const steps = Array.isArray(snap?.steps) ? snap.steps : [];
  const { execById, planArgsById } = buildToolExecutionIndex(steps);
  const frag = document.createDocumentFragment();

  if (snap?.hasMore && Number.isInteger(snap?.nextBeforeIdx) && snap.nextBeforeIdx > 0 && onLoadOlder) {
    frag.appendChild(
      el(
        'div',
        { className: 'rc-load-older-wrap' },
        el(
          'button',
          {
            type: 'button',
            className: 'rc-btn is-sm rc-load-older-btn',
            'data-loading': loadingOlder ? 'true' : 'false',
            disabled: Boolean(loadingOlder),
            onClick: () => onLoadOlder(cid, snap.nextBeforeIdx),
          },
          loadingOlder ? el('span', { className: 'rc-mini-spinner', 'aria-hidden': 'true' }) : null,
          el('span', { text: loadingOlder ? '正在加载更早消息…' : `加载更早消息（步骤 #${snap.nextBeforeIdx} 之前）` })
        )
      )
    );
  }

  if (steps.length === 0 && !streamText && waiting.length === 0 && subWaitingList.length === 0) {
    frag.appendChild(el('div', { className: 'rc-empty', text: '该会话暂无可显示步骤。' }));
  } else {
    let activityBatch = [];
    let errorBatch = [];
    const flushActivity = () => {
      if (activityBatch.length === 0) return;
      const firstIdx = activityBatch[0]?.idx ?? 'x';
      const groupEl = renderActivityGroup(activityBatch, {
        hideThinkingProse,
        execById,
        planArgsById,
        cid,
        groupKey: `act:${firstIdx}`,
      });
      if (groupEl) frag.appendChild(groupEl);
      activityBatch = [];
    };
    const flushErrors = () => {
      if (errorBatch.length === 0) return;
      const firstIdx = errorBatch[0]?.idx ?? 'x';
      frag.appendChild(renderErrorGroup(errorBatch, { cid, groupKey: `err:${firstIdx}` }));
      errorBatch = [];
    };

    for (const step of steps) {
      if (!step) continue;
      if (isInternalSystemStep(step)) {
        continue;
      }
      if (isActivityStep(step)) {
        if (!isVisibleActivityStep(step, hideThinkingProse)) {
          continue;
        }
        flushErrors();
        activityBatch.push(step);
        continue;
      }
      if (isErrorStep(step)) {
        flushActivity();
        errorBatch.push(step);
        continue;
      }
      flushActivity();
      flushErrors();
      frag.appendChild(
        renderStepCard(step, { hideThinkingProse, compact: true, onOpenArtifact, onDownloadFile, cid, execById, planArgsById })
      );
    }
    flushActivity();
    flushErrors();
  }

  const isLiveRunning = turnActive;
  let lastPlannerText = '';
  let lastToolCategory = '';
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (!lastPlannerText && (s?.type === 'PLANNER_RESPONSE' || s?.type === '15')) {
      lastPlannerText = String(s.text || '').trim();
    }
    if (!lastToolCategory && Array.isArray(s?.toolCalls) && s.toolCalls.length > 0) {
      const tc = s.toolCalls[s.toolCalls.length - 1];
      lastToolCategory = humanizeToolCategory(tc?.name || tc?.toolName);
    }
    if (lastPlannerText && lastToolCategory) break;
  }
  const duplicatesLastStep =
    Boolean(streamText) && Boolean(lastPlannerText) && String(streamText).trim() === lastPlannerText;
  const visibleStreamThinking = hideThinkingProse ? '' : streamThinking;

  const hasLiveStreamCard = Boolean(isLiveRunning && (streamText || visibleStreamThinking) && !duplicatesLastStep);
  if (hasLiveStreamCard) {
    frag.appendChild(
      el(
        'div',
        { className: 'rc-stream-card' },
        el(
          'div',
          { className: 'rc-stream-head' },
          el('span', { className: 'rc-pulse' }),
          el('span', { text: '实时生成流' })
        ),
        visibleStreamThinking
          ? makeTrackedDetails(
              { className: 'rc-activity-group' },
              'stream-thinking',
              cid,
              el('summary', { className: 'rc-activity-summary', text: `实时思考 (${visibleStreamThinking.length} 字)` }),
              el('div', { className: 'rc-activity-body' }, el('pre', { className: 'rc-pre', text: visibleStreamThinking }))
            )
          : null,
        streamText ? renderSafeMarkdown(String(streamText)) : null
      )
    );
  }

  const liveExec = collectLiveExecutionState({ steps, snap, execById, planArgsById, state, convo, cid });
  const livePanel = renderLiveExecutionPanel({
    cid,
    isLiveRunning: isLiveRunning && !hasLiveStreamCard && waiting.length === 0,
    backgroundRunning: bgActive,
    lastToolCategory,
    runningTasks: liveExec.runningTasks,
    runningSubagents: liveExec.runningSubagents,
    latestFocus: liveExec.latestFocus,
    latestChecklist: liveExec.latestChecklist,
    onSelectConversation,
  });
  if (livePanel) {
    frag.appendChild(livePanel);
  }

  for (const card of renderWaitingCards(waiting, {
    canWrite,
    hostAttached: Boolean(state.hostAttached && state.wsStatus === 'connected'),
    busyHash:
      (state.approvingByCid instanceof Map ? state.approvingByCid.get(cid) : '') || state.approvingHash || '',
    onApprove,
  })) {
    frag.appendChild(card);
  }

  for (const sub of subWaitingList) {
    if (!sub || !sub.id || !Array.isArray(sub.waitingSteps) || sub.waitingSteps.length === 0) continue;
    const firstW = sub.waitingSteps[0];
    frag.appendChild(
      el(
        'div',
        { className: 'rc-waiting-card' },
        el(
          'div',
          { className: 'rc-waiting-head' },
          el('span', { text: `⏳ 子代理等待审批 · ${sub.title || sub.summary || sub.id.slice(0, 8)}` }),
          el('span', { className: 'rc-pill', 'data-tone': 'warn', text: `${sub.waitingSteps.length} 项` })
        ),
        firstW?.commandLine ? el('pre', { className: 'rc-pre', text: String(firstW.commandLine) }) : null,
        el(
          'div',
          { className: 'rc-dock-group' },
          el('button', {
            type: 'button',
            className: 'rc-btn is-sm',
            text: '查看并实时跟踪该子代理',
            onClick: () => onSelectConversation(sub.id),
          })
        )
      )
    );
  }

  refs.timeline.appendChild(frag);

  if (wasNearBottom) {
    refs.timeline.scrollTop = refs.timeline.scrollHeight;
  } else if (prevCid === cid) {
    refs.timeline.scrollTop = prevScrollTop;
  }
}
