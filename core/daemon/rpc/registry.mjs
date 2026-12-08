import { RPC_CONTRACT } from '../../../studio/shared/rpc-contract.mjs';

export function createRpcRegistry(contract = RPC_CONTRACT) {
  const handlers = new Map();
  const actions = new Map();

  function defineRpc(canonicalName, { handler, effects = [] }) {
    const legacy = Object.hasOwn(contract, canonicalName) ? contract[canonicalName].legacy : [];
    const names = [canonicalName, ...legacy];
    const seen = new Set();
    for (const name of names) {
      if (seen.has(name) || actions.has(name)) throw new Error(`Duplicate RPC action: ${name}`);
      seen.add(name);
    }
    if (typeof handler !== 'function') throw new TypeError(`Missing RPC handler: ${canonicalName}`);
    const entry = Object.freeze({ canonicalName, handler, effects: Object.freeze([...effects]) });
    handlers.set(canonicalName, entry);
    for (const name of names) actions.set(name, entry);
  }

  function assertContractParity() {
    const missing = Object.keys(contract).filter((name) => !handlers.has(name));
    const extra = [...handlers.keys()].filter((name) => !Object.hasOwn(contract, name));
    if (missing.length || extra.length) {
      throw new Error(`RPC contract mismatch. Missing: [${missing.join(', ')}]. Extra: [${extra.join(', ')}].`);
    }
  }

  return { defineRpc, assertContractParity, resolveRpc: (action) => actions.get(action) };
}

export const { defineRpc, assertContractParity, resolveRpc } = createRpcRegistry();

// Existing services still use their original action names internally.
export function defineServiceRpc(canonicalName, handler, effects) {
  const [legacyAction] = RPC_CONTRACT[canonicalName].legacy;
  defineRpc(canonicalName, {
    handler: (payload, callerEntry) => handler(legacyAction, payload, callerEntry),
    effects,
  });
}
