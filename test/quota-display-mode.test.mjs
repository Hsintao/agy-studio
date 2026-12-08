import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { DEFAULT_STUDIO_PREFS, sanitizeStudioPrefs } from '../studio/shared/prefs-schema.mjs';
import { createStudioPrefsRuntime } from '../studio/modules/studio-prefs.mjs';
import { renderL2Workspace } from '../studio/modules/settings/views.mjs';
import { createCustomRuntime } from '../user/src/core/runtime-ctx.mjs';
import { createMetricsQuotaModule } from '../user/src/modules/metrics-quota.mjs';
import { createOverviewPanelModule } from '../user/src/modules/overview-panel.mjs';

test('quotaDisplayMode defaults to used and sanitizes invalid values', () => {
  assert.equal(DEFAULT_STUDIO_PREFS.quotaDisplayMode, 'used');
  assert.equal(sanitizeStudioPrefs({}).quotaDisplayMode, 'used');
  assert.equal(sanitizeStudioPrefs({ quotaDisplayMode: 'used' }).quotaDisplayMode, 'used');
  assert.equal(sanitizeStudioPrefs({ quotaDisplayMode: 'remaining' }).quotaDisplayMode, 'remaining');
  assert.equal(sanitizeStudioPrefs({ quotaDisplayMode: 'bogus' }).quotaDisplayMode, 'used');
});

test('renderL2Workspace includes quotaDisplayMode segmented control', () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const doc = dom.window.document;
  try {
    const host = doc.createElement('div');
    host.appendChild(
      renderL2Workspace(
        {
          ...DEFAULT_STUDIO_PREFS,
          quotaDisplayMode: 'remaining',
        },
        { modules: { claudeUxContextRing: true } },
        { state: {}, L: (zh) => zh, doc }
      )
    );
    assert.ok(host.querySelector('[data-ms-seg-key="quotaDisplayMode"][data-ms-seg-val="used"]'));
    assert.ok(host.querySelector('[data-ms-seg-key="quotaDisplayMode"][data-ms-seg-val="remaining"][aria-checked="true"]'));
    assert.match(host.textContent || '', /额度显示方式/);
  } finally {
    dom.window.close();
  }
});

test('studioPrefs syncs data-agy-quota-display and desktop quota views update live', () => {
  const dom = new JSDOM(
    '<!doctype html><html><body><div data-testid="overview-panel"><div class="overflow-y-auto"><div id="ag-claude-ov-sections"></div></div></div></body></html>',
    { url: 'http://localhost/' }
  );
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevCustomEvent = globalThis.CustomEvent;
  const prevLocalStorage = globalThis.localStorage;
  const prevRAF = globalThis.requestAnimationFrame;
  const prevCAF = globalThis.cancelAnimationFrame;

  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.CustomEvent = dom.window.CustomEvent;
  globalThis.localStorage = dom.window.localStorage;
  globalThis.requestAnimationFrame = () => 0;
  globalThis.cancelAnimationFrame = () => {};

  const events = [];
  dom.window.addEventListener('agy:quota-display-mode-changed', (e) => {
    events.push(e.detail?.mode);
  });

  const studioPrefs = createStudioPrefsRuntime({ initialPrefs: { ...DEFAULT_STUDIO_PREFS } });
  const rt = createCustomRuntime({ modules: { i18n: true, claudeUxContextRing: true, claudeUxOverviewPanel: true } });
  const mq = createMetricsQuotaModule(rt);
  const ov = createOverviewPanelModule(rt, mq);

  try {
    assert.equal(dom.window.document.documentElement.getAttribute('data-agy-quota-display'), 'used');

    const sampleGroups = [
      {
        displayName: 'Gemini Models',
        buckets: [{ window: '5h', remainingFraction: 0.7 }],
      },
      {
        displayName: 'Other Models',
        buckets: [{ window: 'weekly', remainingFraction: 0.05 }],
      },
    ];
    rt.state.cachedQuotaGroups = sampleGroups;
    rt.state.quotaPopoverOpen = true;

    // 1. Default 'used' mode
    mq.renderQuotaPopoverBody();
    const pop = dom.window.document.getElementById('ag-claude-quota-popover');
    assert.ok(pop);
    assert.match(pop.innerHTML, /套餐使用限额/);
    assert.match(pop.innerHTML, /<span class="ag-qp-pct">30%<\/span>/);
    assert.match(pop.innerHTML, /width:30\.0%/);
    assert.match(mq.formatRingQuotaSummary(sampleGroups), /5h 30%/);

    ov.renderOverviewPanel(true);
    const ovEl = dom.window.document.getElementById('ag-claude-ov-sections');
    assert.match(ovEl.innerHTML, /30% 已用/);
    assert.match(ovEl.innerHTML, /width:95\.0%;background:#DC2626/);
    assert.match(ovEl.innerHTML, /<span class="ag-ov-mini-pct">95%<\/span>/);
    const usedLitSegs = (ovEl.innerHTML.match(/class="ag-ov-seg" style="background:var\(--ag-ov-blue/g) || []).length;
    assert.equal(usedLitSegs, 6);

    // 2. Switch to 'remaining' mode via studioPrefs.patch -> live DOM update
    studioPrefs.patch({ quotaDisplayMode: 'remaining' }, { skipDaemon: true });
    assert.equal(dom.window.document.documentElement.getAttribute('data-agy-quota-display'), 'remaining');
    assert.deepEqual(events.slice(-1), ['remaining']);

    assert.match(pop.innerHTML, /套餐可用额度/);
    assert.match(pop.innerHTML, /<span class="ag-qp-pct">70% 可用<\/span>/);
    assert.match(pop.innerHTML, /width:70\.0%/);
    assert.match(mq.formatRingQuotaSummary(sampleGroups), /5h 70%可用/);

    assert.match(ovEl.innerHTML, /70% 可用/);
    const remLitSegs = (ovEl.innerHTML.match(/class="ag-ov-seg" style="background:var\(--ag-ov-blue/g) || []).length;
    assert.equal(remLitSegs, 14);
    // Low remaining (5% left = 95% used) keeps red severity warning color while showing 5% bar
    assert.match(ovEl.innerHTML, /width:5\.0%;background:#DC2626/);
    assert.match(ovEl.innerHTML, /<span class="ag-ov-mini-pct">5%<\/span>/);
  } finally {
    ov.dispose();
    mq.dispose();
    studioPrefs.dispose?.();
    dom.window.close();
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.CustomEvent = prevCustomEvent;
    globalThis.localStorage = prevLocalStorage;
    globalThis.requestAnimationFrame = prevRAF;
    globalThis.cancelAnimationFrame = prevCAF;
  }
});
