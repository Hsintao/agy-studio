import { checkSubagentClusterGuard, checkSubagentRunCommandWaitGuard } from '../lib/fleet-nudges.mjs';

export function evaluate(event, ctx) {
  if (event !== 'PreToolUse' || !ctx.fleetActive) return null;
  const { toolName, args, repoPolicy } = ctx;
  return checkSubagentRunCommandWaitGuard(toolName, args) || checkSubagentClusterGuard(toolName, args, repoPolicy);
}
