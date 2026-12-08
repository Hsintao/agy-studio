/**
 * AGY Studio Remote PWA — Pure-DOM Zero-XSS Markdown Renderer
 * Strict invariant: NEVER use unsafe HTML injection APIs; build DOM with createElement + textContent only.
 */
import { copyTextWithFeedback, el } from './ui-helpers.mjs';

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
