/**
 * AGY Studio Codex Review — Pure Node Stdio MCP Server (JSON-RPC 2.0).
 * Pure Node built-ins + ./lib/* only (I5 standalone plugin invariant).
 * Never writes diagnostic logs to stdout; reaps all active jobs on stdin EOF/signals.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyCodexTransport,
  evaluateRepoAccess,
  probeCodexAuthStatus,
  readCodexConfig,
} from './lib/codex-policy.mjs';
import {
  cancelJob,
  defaultActiveJobs,
  killAllActiveJobs,
  listActiveJobs,
  probeCodexBinary,
  reapStaleRecordedPids,
  runCodexReview,
} from './lib/codex-runner.mjs';

const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

export const MCP_TOOLS = Object.freeze([
  {
    name: 'codex_review',
    description:
      'Run an optional read-only cross-family backend code review via local OpenAI Codex CLI (--sandbox read-only --ephemeral) with relay repo allowlist enforcement and strict schema output.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['cwd', 'prompt'],
      properties: {
        cwd: { type: 'string', description: 'Absolute repository or worktree directory path.' },
        prompt: { type: 'string', description: 'Focused review instructions, diff scope, and invariants (no secrets).' },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of focus file paths contained within cwd.',
        },
        model: { type: 'string', description: 'Optional Codex model override.' },
        reasoning_effort: {
          type: 'string',
          enum: ['minimal', 'low', 'medium', 'high', 'xhigh'],
          description: 'Optional reasoning effort override (default from config or high).',
        },
        timeout_sec: {
          type: 'number',
          description: 'Optional wall-clock timeout in seconds (clamped 5..1800, default 900).',
        },
      },
    },
  },
  {
    name: 'codex_status',
    description:
      'Inspect local Codex CLI binary, auth configuration boolean, active provider/relay transport, active jobs, and optional repository allowlist verdict.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        cwd: { type: 'string', description: 'Optional target repository path to evaluate against relay policy.' },
      },
    },
  },
  {
    name: 'codex_cancel',
    description:
      'Cancel a specific running codex_review job by job_id or cancel all active jobs ("all"), terminating entire process trees.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        job_id: { type: 'string', description: 'Target job_id, or "all" / omitted to cancel all active jobs.' },
      },
    },
  },
]);

function makeJsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function makeJsonRpcError(id, code, message, data = undefined) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: '2.0', id, error: err };
}

function makeToolResultPayload(obj, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }],
    isError: Boolean(isError),
  };
}

export async function handleToolCall(name, rawArgs = {}, runtimeOpts = {}) {
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
  const runnerFn = runtimeOpts.runCodexReviewFn || runCodexReview;
  const cancelJobFn = runtimeOpts.cancelJobFn || cancelJob;
  const killAllFn = runtimeOpts.killAllActiveJobsFn || killAllActiveJobs;
  const listJobsFn = runtimeOpts.listActiveJobsFn || listActiveJobs;
  const registry = runtimeOpts.jobRegistry || defaultActiveJobs;

  if (name === 'codex_review') {
    const res = await runnerFn(args, runtimeOpts);
    return makeToolResultPayload(res, !res?.ok);
  }

  if (name === 'codex_status') {
    const binary = probeCodexBinary(runtimeOpts);
    const { exists, configPath, config } = readCodexConfig(runtimeOpts);
    const transport = classifyCodexTransport(config, runtimeOpts);
    const auth = probeCodexAuthStatus(runtimeOpts);
    const activeJobs = listJobsFn(registry, runtimeOpts.now || Date.now);
    const status = {
      ok: true,
      codex: binary,
      auth: {
        configured: Boolean(auth.configured),
        method: auth.method,
        summary: auth.summary,
      },
      config: {
        exists,
        config_path: configPath,
        model: config.model || null,
        reasoning_effort: config.model_reasoning_effort || null,
      },
      transport,
      active_jobs: activeJobs,
    };
    if (typeof args.cwd === 'string' && args.cwd.trim()) {
      status.repo_access = evaluateRepoAccess(args.cwd, runtimeOpts);
    }
    return makeToolResultPayload(status, false);
  }

  if (name === 'codex_cancel') {
    const target = typeof args.job_id === 'string' ? args.job_id.trim() : '';
    const res =
      !target || target.toLowerCase() === 'all'
        ? await killAllFn('mcp_cancel', runtimeOpts)
        : await cancelJobFn(target, 'mcp_cancel', runtimeOpts);
    return makeToolResultPayload(res, !res?.ok);
  }

  return null;
}

export async function dispatchJsonRpcMessage(msg, runtimeOpts = {}) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return makeJsonRpcError(null, -32600, 'Invalid Request');
  }
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
  const id = hasId ? msg.id : null;
  const method = typeof msg.method === 'string' ? msg.method : '';

  if (!method) {
    return hasId ? makeJsonRpcError(id, -32600, 'Invalid Request: missing method') : null;
  }

  // Notifications carry no id and expect no JSON-RPC response.
  if (!hasId || method.startsWith('notifications/')) {
    return null;
  }

  if (method === 'initialize') {
    const reqProto = msg.params?.protocolVersion;
    const protocolVersion =
      typeof reqProto === 'string' && reqProto.trim() ? reqProto.trim() : DEFAULT_PROTOCOL_VERSION;
    return makeJsonRpcResult(id, {
      protocolVersion,
      capabilities: {
        tools: {},
      },
      serverInfo: {
        name: 'maga-codex',
        version: '1.0.0',
      },
    });
  }

  if (method === 'ping') {
    return makeJsonRpcResult(id, {});
  }

  if (method === 'tools/list') {
    return makeJsonRpcResult(id, { tools: MCP_TOOLS });
  }

  if (method === 'tools/call') {
    const toolName = typeof msg.params?.name === 'string' ? msg.params.name : '';
    if (!toolName) {
      return makeJsonRpcError(id, -32602, 'Invalid params: missing tool name');
    }
    const toolRes = await handleToolCall(toolName, msg.params?.arguments || {}, runtimeOpts);
    if (!toolRes) {
      return makeJsonRpcError(id, -32602, `Invalid params: unknown tool '${toolName}'`);
    }
    return makeJsonRpcResult(id, toolRes);
  }

  return makeJsonRpcError(id, -32601, `Method not found: ${method}`);
}

export function createMcpServer(opts = {}) {
  const input = opts.input || process.stdin;
  const output = opts.output || process.stdout;
  const runtimeOpts = { ...opts, jobRegistry: opts.jobRegistry || defaultActiveJobs };
  const killAllFn = runtimeOpts.killAllActiveJobsFn || killAllActiveJobs;
  if (!runtimeOpts.skipStartupReap) {
    void reapStaleRecordedPids(runtimeOpts).catch(() => {});
  }

  let lineBuf = '';
  let shuttingDown = false;
  let shutdownPromise = null;
  const inFlight = new Set();

  const writeMessage = (payload) => {
    if (!payload || output.destroyed || output.writableEnded) return;
    try {
      output.write(`${JSON.stringify(payload)}\n`);
    } catch {}
  };

  const processLine = async (rawLine) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      writeMessage(makeJsonRpcError(null, -32700, 'Parse error'));
      return;
    }

    try {
      const resp = await dispatchJsonRpcMessage(parsed, runtimeOpts);
      if (resp) writeMessage(resp);
    } catch (err) {
      const hasId = parsed && typeof parsed === 'object' && parsed.id !== undefined;
      if (hasId) {
        writeMessage(makeJsonRpcError(parsed.id, -32603, String(err?.message || err || 'Internal error')));
      }
    }
  };

  const onData = (chunk) => {
    lineBuf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    const lines = lineBuf.split(/\r?\n/);
    lineBuf = lines.pop() || '';
    for (const line of lines) {
      const p = processLine(line).finally(() => inFlight.delete(p));
      inFlight.add(p);
    }
  };

  const shutdown = (reason = 'mcp_disconnect') => {
    if (shuttingDown) return shutdownPromise;
    shuttingDown = true;
    shutdownPromise = (async () => {
      try {
        await killAllFn(reason, runtimeOpts);
      } catch {}
      if (inFlight.size > 0) {
        await Promise.race([
          Promise.allSettled([...inFlight]),
          new Promise((resolve) => {
            const t = setTimeout(resolve, 50);
            t?.unref?.();
          }),
        ]);
      }
      if (typeof opts.onShutdown === 'function') {
        try {
          await opts.onShutdown(reason);
        } catch {}
      }
    })();
    return shutdownPromise;
  };

  const onInputClose = () => {
    if (lineBuf.trim()) {
      const p = processLine(lineBuf).finally(() => inFlight.delete(p));
      inFlight.add(p);
      lineBuf = '';
    }
    void shutdown('mcp_disconnect');
  };

  input.on('data', onData);
  input.once('end', onInputClose);
  input.once('close', onInputClose);

  return {
    shutdown,
    waitIdle: () => Promise.allSettled([...inFlight]),
    destroy: () => {
      input.removeListener('data', onData);
      input.removeListener('end', onInputClose);
      input.removeListener('close', onInputClose);
    },
  };
}

function isDirectMain() {
  if (!process.argv[1]) return false;
  try {
    const selfPath = fs.realpathSync.native(fileURLToPath(import.meta.url)).toLowerCase();
    const entryPath = fs.realpathSync.native(path.resolve(process.argv[1])).toLowerCase();
    return selfPath === entryPath;
  } catch {
    return false;
  }
}

if (isDirectMain()) {
  const server = createMcpServer({
    onShutdown: () => {
      // Allow pending stdout flushes briefly before exiting.
      const exitTimer = setTimeout(() => process.exit(0), 25);
      exitTimer.unref?.();
    },
  });
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.once(sig, () => {
      void server.shutdown(`signal_${sig}`).then(() => process.exit(0));
    });
  }
}
