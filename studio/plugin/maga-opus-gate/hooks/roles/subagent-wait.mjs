import { evaluateChildBudget } from '../lib/child-budget.mjs';
import { checkSubagentClusterGuard, checkSubagentRunCommandWaitGuard } from '../lib/fleet-nudges.mjs';

export function evaluate(event, ctx) {
  if (!ctx.fleetActive || (event !== 'PreToolUse' && event !== 'PreInvocation')) return null;
  if (event === 'PreToolUse') {
    const { toolName, args, repoPolicy } = ctx;
    const waitDeny = checkSubagentRunCommandWaitGuard(toolName, args);
    if (waitDeny) return waitDeny;
    const clusterAsk = checkSubagentClusterGuard(toolName, args, repoPolicy);
    const budgetRes = evaluateChildBudget(event, ctx);
    return budgetRes || clusterAsk;
  }
  return evaluateChildBudget(event, ctx);
}
