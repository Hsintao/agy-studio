import { defineServiceRpc } from '../registry.mjs';

async function handleAction(action, payload) {
  const { handleAnchorsRpc } = await import('../../../../studio/daemon/anchors-service.mjs');
  return handleAnchorsRpc(action, payload);
}

for (const name of [
  'anchors.status.get',
  'anchors.charter.get',
  'anchors.charter.update',
  'anchors.handoff.create',
  'anchors.lineage.record',
  'anchors.handoffTitle.generate',
  'anchors.plugin.sync',
  'anchors.retiredFiles.cleanup',
]) {
  defineServiceRpc(name, handleAction);
}
