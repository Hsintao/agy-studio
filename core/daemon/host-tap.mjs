/**
 * Leaf CDP Host-Tap Helpers (Acyclic, Independent of Remote Gateway State).
 * Shared by `remote-bridge.mjs` and daemon-side `auto-compact-runner.mjs`.
 */
import { attachedTargets } from './env.mjs';

export const DEFAULT_TAP_INVOKE_METHODS = new Set([
  'convo.owns',
  'convo.create',
  'convo.send',
  'convo.approve',
  'convo.cancel',
  'convo.compact',
  'models.list',
  'models.select',
]);

/** Returns all currently attached, host-confirmed Electron page targets with open WebSockets. */
export function getConfirmedHostEntries() {
  const pages = [];
  for (const [, entry] of attachedTargets.entries()) {
    if (entry?.hostConfirmed && entry.type === 'page' && entry.ws?.readyState === WebSocket.OPEN) {
      pages.push(entry);
    }
  }
  return pages;
}

/** Scores cached `window.__agRemoteTap.getCapabilities()` descriptors for primary host tie-breaking. */
export function scoreHostCapabilities(tapCap) {
  if (!tapCap || !tapCap.capabilities) return -1;
  const c = tapCap.capabilities;
  return (
    (c.reduxSummaries ? 8 : 0) +
    (c.agentStream ? 4 : 0) +
    (c.sendMessage ? 2 : 0) +
    (c.approval ? 2 : 0) +
    (c.cancel ? 1 : 0)
  );
}

/** Picks the best confirmed host synchronously using cached capability scores. */
export function pickPrimaryHostEntry() {
  const hosts = getConfirmedHostEntries();
  if (hosts.length === 0) return null;
  if (hosts.length === 1) return hosts[0];
  let best = hosts[0];
  let bestScore = typeof best._remoteCapScore === 'number' ? best._remoteCapScore : -1;
  for (const h of hosts) {
    const score = typeof h._remoteCapScore === 'number' ? h._remoteCapScore : -1;
    if (score > bestScore) {
      best = h;
      bestScore = score;
    }
  }
  return best;
}

function hasFreshRemoteCapCache(entry, nowTs, maxCacheAgeMs) {
  return Boolean(
    maxCacheAgeMs > 0 &&
      entry?._remoteCap &&
      entry._remoteCapAt &&
      nowTs - entry._remoteCapAt < maxCacheAgeMs &&
      entry._remoteCap.capabilities?.reduxSummaries
  );
}

async function refreshHostCap(entry, maxCacheAgeMs) {
  const nowTs = Date.now();
  if (hasFreshRemoteCapCache(entry, nowTs, maxCacheAgeMs)) {
    return typeof entry._remoteCapScore === 'number' ? entry._remoteCapScore : scoreHostCapabilities(entry._remoteCap);
  }
  const r = await evalOnHost(entry, 'window.__agRemoteTap ? window.__agRemoteTap.getCapabilities() : null', 2500);
  const cap = r.ok && r.value && typeof r.value === 'object' ? r.value : null;
  if (cap) {
    entry._remoteCap = cap;
    entry._remoteCapScore = scoreHostCapabilities(cap);
    entry._remoteCapAt = cap.capabilities?.reduxSummaries ? Date.now() : 0;
  } else {
    entry._remoteCap = null;
    entry._remoteCapAt = 0;
    entry._remoteCapScore = -1;
  }
  return cap ? entry._remoteCapScore : -1;
}

/** Resolves the highest-capability confirmed host, refreshing cached tap capabilities when stale. */
export async function resolvePrimaryHostEntry({ maxCacheAgeMs = 15_000 } = {}) {
  const hosts = getConfirmedHostEntries();
  if (hosts.length === 0) return null;
  if (hosts.length === 1) {
    await refreshHostCap(hosts[0], maxCacheAgeMs);
    return hosts[0];
  }
  const results = await Promise.all(
    hosts.map(async (entry) => ({
      entry,
      score: await refreshHostCap(entry, maxCacheAgeMs),
    }))
  );
  results.sort((a, b) => b.score - a.score);
  return results[0]?.entry || hosts[0];
}

/** Evaluates an expression inside a confirmed host's trusted isolated world over CDP. */
export async function evalOnHost(entry, expression, timeoutMs = 4500) {
  if (!entry?.hostConfirmed || entry.ws?.readyState !== WebSocket.OPEN) {
    return { ok: false, error: 'host_not_ready' };
  }
  const params = {
    expression,
    awaitPromise: true,
    returnByValue: true,
    ...(entry.trustedContextId !== null ? { contextId: entry.trustedContextId } : {}),
  };
  try {
    const res = await entry.send('Runtime.evaluate', params, timeoutMs);
    if (res?.exceptionDetails) {
      return { ok: false, error: res.exceptionDetails.text || 'cdp_eval_exception' };
    }
    return { ok: true, value: res?.result?.result?.value ?? null };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

function serializeEvalJson(val) {
  return JSON.stringify(val).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/** Invokes an allowlisted `window.__agRemoteTap.invoke` method on the target host entry. */
export async function invokeTapOnHost(
  entry,
  method,
  payload,
  timeoutMs = 8000,
  { tapMethods = DEFAULT_TAP_INVOKE_METHODS } = {}
) {
  if (!tapMethods.has(method)) {
    return { ok: false, error: 'disallowed_invoke_method' };
  }
  const expr = `window.__agRemoteTap && typeof window.__agRemoteTap.invoke === 'function' ? window.__agRemoteTap.invoke(${serializeEvalJson(method)}, ${serializeEvalJson(payload)}) : { ok: false, error: "tap_invoke_unavailable" }`;
  return evalOnHost(entry, expr, timeoutMs);
}

/** Resolves the best confirmed host owning `cascadeId` (fast-path when only one host is attached). */
export async function resolveHostForCascade(cascadeId, { tapMethods = DEFAULT_TAP_INVOKE_METHODS } = {}) {
  const hosts = getConfirmedHostEntries();
  if (hosts.length === 0) {
    throw Object.assign(new Error('host_not_attached'), { code: 'host_not_attached' });
  }
  if (hosts.length === 1) return hosts[0];
  const checks = await Promise.all(
    hosts.map(async (entry) => {
      const [ownRes, capRes] = await Promise.all([
        invokeTapOnHost(entry, 'convo.owns', { cascadeId }, 2000, { tapMethods }),
        entry._remoteCap
          ? Promise.resolve({ ok: true, value: entry._remoteCap })
          : evalOnHost(entry, 'window.__agRemoteTap ? window.__agRemoteTap.getCapabilities() : null', 1500),
      ]);
      if (!entry._remoteCap && capRes?.ok && capRes.value && typeof capRes.value === 'object') {
        entry._remoteCap = capRes.value;
        entry._remoteCapScore = scoreHostCapabilities(capRes.value);
      }
      const owned = Boolean(ownRes.ok && ownRes.value?.ok && ownRes.value.owned);
      const active = Boolean(ownRes.ok && ownRes.value?.ok && ownRes.value.active);
      const ownRank = owned ? (active ? 3 : 2) : 0;
      const capScore = typeof entry._remoteCapScore === 'number' ? entry._remoteCapScore : -1;
      return { entry, ownRank, capScore };
    })
  );
  checks.sort((a, b) => (b.ownRank !== a.ownRank ? b.ownRank - a.ownRank : b.capScore - a.capScore));
  return checks[0].entry;
}

/**
 * Queries all confirmed hosts via `convo.owns` so callers know both the best target host
 * and whether the cascade is currently open & visible in any desktop window.
 */
export async function inspectCascadeHostPresence(cascadeId, { tapMethods = DEFAULT_TAP_INVOKE_METHODS } = {}) {
  const hosts = getConfirmedHostEntries();
  if (hosts.length === 0) {
    return { host: null, owned: false, active: false, visible: false, hasVisibleActiveHost: false, hostCount: 0, probeOk: false };
  }
  const checks = await Promise.all(
    hosts.map(async (entry) => {
      const [ownRes, capRes] = await Promise.all([
        invokeTapOnHost(entry, 'convo.owns', { cascadeId }, 2000, { tapMethods }),
        entry._remoteCap
          ? Promise.resolve({ ok: true, value: entry._remoteCap })
          : evalOnHost(entry, 'window.__agRemoteTap ? window.__agRemoteTap.getCapabilities() : null', 1500),
      ]);
      if (!entry._remoteCap && capRes?.ok && capRes.value && typeof capRes.value === 'object') {
        entry._remoteCap = capRes.value;
        entry._remoteCapScore = scoreHostCapabilities(capRes.value);
      }
      const ok = Boolean(ownRes.ok && ownRes.value?.ok);
      const owned = Boolean(ok && ownRes.value.owned);
      const active = Boolean(ok && ownRes.value.active);
      const visible = ok ? (ownRes.value.visible !== undefined ? Boolean(ownRes.value.visible) : true) : false;
      const ownRank = owned ? (active ? 3 : 2) : active ? 1 : 0;
      const capScore = typeof entry._remoteCapScore === 'number' ? entry._remoteCapScore : -1;
      return { entry, ok, owned, active, visible, ownRank, capScore };
    })
  );

  const okChecks = checks.filter((c) => c.ok);
  if (okChecks.length === 0) {
    return {
      host: null,
      owned: false,
      active: false,
      visible: false,
      hasVisibleActiveHost: false,
      hostCount: hosts.length,
      probeOk: false,
    };
  }

  okChecks.sort((a, b) => (b.ownRank !== a.ownRank ? b.ownRank - a.ownRank : b.capScore - a.capScore));
  const best = okChecks[0];
  const hasVisibleActiveHost = okChecks.some((c) => c.active && c.visible);
  return {
    host: best.entry,
    owned: best.owned,
    active: best.active,
    visible: best.visible,
    hasVisibleActiveHost,
    hostCount: hosts.length,
    probeOk: true,
  };
}
