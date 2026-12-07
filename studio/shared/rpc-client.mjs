/**
 * Typed Desktop Project RPC Client (pure zero-dep ESM for Browser & Node tests).
 * Maps canonical `domain.noun.verb` contract keys and legacy aliases onto `window.__agProjectCall`.
 */
import { RPC_CONTRACT } from './rpc-contract.mjs';

const LEGACY_TO_CANONICAL = new Map();
for (const [canonical, spec] of Object.entries(RPC_CONTRACT)) {
  if (!Array.isArray(spec?.legacy)) continue;
  for (const alias of spec.legacy) {
    if (typeof alias === 'string' && alias) {
      LEGACY_TO_CANONICAL.set(alias, canonical);
    }
  }
}

export function resolveRpcAction(name) {
  const raw = typeof name === 'string' ? name.trim() : '';
  if (!raw) return '';
  if (Object.prototype.hasOwnProperty.call(RPC_CONTRACT, raw)) return raw;
  return LEGACY_TO_CANONICAL.get(raw) || raw;
}

export function getRpcTimeoutMs(name, overrideTimeoutMs) {
  if (typeof overrideTimeoutMs === 'number' && Number.isFinite(overrideTimeoutMs) && overrideTimeoutMs > 0) {
    return overrideTimeoutMs;
  }
  const canonical = resolveRpcAction(name);
  return RPC_CONTRACT[canonical]?.timeoutMs ?? 5000;
}

export function createRpcClient(options = {}) {
  const hasExplicitCall =
    options != null &&
    Object.prototype.hasOwnProperty.call(options, 'call') &&
    options.call !== undefined;

  const resolveCall = () => {
    if (hasExplicitCall) return options.call;
    return typeof window !== 'undefined' ? window.__agProjectCall : null;
  };

  async function callAction(name, payload = {}, opts = {}) {
    const canonical = resolveRpcAction(name);
    if (!canonical) {
      return { ok: false, error: 'invalid_rpc_action' };
    }
    const bridgeCall = resolveCall();
    if (typeof bridgeCall !== 'function') {
      return { ok: false, error: 'bridge_unavailable' };
    }
    const explicitTimeout = typeof opts === 'number' ? opts : opts?.timeoutMs;
    const timeoutMs = explicitTimeout ?? RPC_CONTRACT[canonical]?.timeoutMs ?? 5000;
    try {
      const res = await bridgeCall(canonical, payload ?? {}, timeoutMs);
      const legacyAlias = RPC_CONTRACT[canonical]?.legacy?.[0];
      if (
        legacyAlias &&
        legacyAlias !== canonical &&
        res &&
        res.ok === false &&
        typeof res.error === 'string' &&
        res.error.startsWith('unknown_action')
      ) {
        return await bridgeCall(legacyAlias, payload ?? {}, timeoutMs);
      }
      return res;
    } catch (err) {
      return {
        ok: false,
        error: 'rpc_call_failed',
        message: String(err?.message || err),
      };
    }
  }

  const client = Object.create(null);
  client.call = callAction;
  client.resolve = resolveRpcAction;
  client.isAvailable = () => typeof resolveCall() === 'function';

  const namespaces = [];
  for (const key of Object.keys(RPC_CONTRACT)) {
    const parts = key.split('.');
    let node = client;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i];
      if (!node[seg] || typeof node[seg] !== 'object') {
        const child = Object.create(null);
        node[seg] = child;
        namespaces.push(child);
      }
      node = node[seg];
    }
    const leaf = parts[parts.length - 1];
    node[leaf] = (payload = {}, opts = {}) => callAction(key, payload, opts);
  }

  for (let i = namespaces.length - 1; i >= 0; i -= 1) {
    Object.freeze(namespaces[i]);
  }
  return Object.freeze(client);
}

export const desktopRpc = createRpcClient();
