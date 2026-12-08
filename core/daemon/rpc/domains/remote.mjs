import { defineServiceRpc } from '../registry.mjs';

async function handleAction(action, payload) {
  const { handleRemoteSettingsRpc } = await import('../../remote/settings-rpc.mjs');
  return handleRemoteSettingsRpc(action, payload);
}

for (const name of [
  'remote.status.get',
  'remote.config.save',
  'remote.pairing.create',
  'remote.device.revoke',
  'remote.deviceRole.update',
  'remote.diagnostics.run',
]) {
  defineServiceRpc(name, handleAction);
}
