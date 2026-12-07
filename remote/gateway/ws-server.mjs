/**
 * MAGA Remote Gateway — Lightweight RFC 6455 WebSocket Server & maga-remote/1 Session Handler
 * Features: 128KB frame cap, 5s hello timeout, epoch + 512-entry non-stream ring buffer,
 * zero-race welcome buffering, server ping/pong watchdog, 1MB backpressure guard,
 * watch leak protection, and live device revocation kicking (4001).
 * Zero third-party dependencies (Node >= 22 built-ins only).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_TICKETS_PER_DEVICE, ensureRemoteDir, getRemotePaths, readDevices, readJsonSafe, writeJsonAtomic } from './config.mjs';
import {
  WS_DEFLATE_MIN_BYTES,
  clientOffersPerMessageDeflate,
  deflateWsPayload,
  encodeClosePayload,
  encodeWsFrame,
  filterSummariesDeltaForWatcher,
  inflateWsPayload,
  seedWatcherConvoSigs,
  writeHttpRejection,
} from './ws-codec.mjs';

const DEFAULT_MAX_CONCURRENT_READS = 16;

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const PRE_AUTH_MAX_FRAME_BYTES = 32 * 1024;
const MAX_FRAME_BYTES = 2 * 1024 * 1024;
const MAX_MEDIA_ITEMS = 4;
const MAX_MEDIA_B64_ITEM = 620_000;
const MAX_MEDIA_B64_TOTAL = 1_400_000;
const ALLOWED_MEDIA_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const BASE64_RE = /^[A-Za-z0-9+/=]+$/;
const MAX_RING_SIZE = 512;
const MAX_WELCOME_BUFFER_SIZE = 512;
const DEFAULT_MAX_WRITE_BUFFER_BYTES = 1024 * 1024; // 1MB backpressure cap
const DEFAULT_PING_INTERVAL_MS = 20_000;
const DEFAULT_REVOCATION_CHECK_MS = 2000;
const DEFAULT_MAX_WRITES_PER_MINUTE = 20;
const DEFAULT_MAX_CONCURRENT_WRITES = 4;
const DEFAULT_IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const MAX_IDEMPOTENCY_ENTRIES = 2048;
const MAX_WRITE_TEXT_CHARS = 16384;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY_RE = /^[a-zA-Z0-9._:-]{8,128}$/;
const WAITING_HASH_RE = /^[0-9a-f]{16}$/i;
const PROPOSAL_ID_RE = /^[A-Za-z0-9._:-]{4,128}$/;
const ARTIFACT_NAME_RE = /^[A-Za-z0-9._-]{1,128}\.md$/i;
const COMMIT_HASH_RE = /^[0-9a-f]{7,40}$/i;
const PROJECT_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const READ_METHODS = new Set([
  'convo.list',
  'convo.snapshot',
  'convo.watch',
  'convo.resumeState',
  'convo.artifacts',
  'convo.artifactRead',
  'convo.receipt',
  'project.gitStatus',
  'project.gitDiff',
  'studio.overview',
  'studio.inbox',
  'models.list',
  'fs.listDirs',
  'file.downloadTicket',
  'file.uploadTicket',
]);
const READ_PASSTHROUGH_SPECS = Object.freeze({
  'convo.artifacts': {
    timeoutMs: 6500,
    build(params) {
      const cascadeId = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
      if (!UUID_RE.test(cascadeId)) return { error: 'invalid_cascade_id' };
      return { params: { cascadeId } };
    },
  },
  'convo.artifactRead': {
    timeoutMs: 8000,
    build(params) {
      const cascadeId = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
      if (!UUID_RE.test(cascadeId)) return { error: 'invalid_cascade_id' };
      const fileName = typeof params.fileName === 'string' ? params.fileName.trim() : '';
      if (!ARTIFACT_NAME_RE.test(fileName) || fileName.includes('..')) return { error: 'invalid_artifact_name' };
      return { params: { cascadeId, fileName } };
    },
  },
  'convo.receipt': {
    timeoutMs: 10_000,
    build(params) {
      const cascadeId = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
      if (!UUID_RE.test(cascadeId)) return { error: 'invalid_cascade_id' };
      const projectId = typeof params.projectId === 'string' ? params.projectId.trim() : '';
      if (projectId && !PROJECT_ID_RE.test(projectId)) return { error: 'invalid_project_id' };
      const lang = typeof params.lang === 'string' && /^(?:zh|en)/i.test(params.lang.trim()) ? params.lang.trim().slice(0, 12) : '';
      return {
        params: {
          cascadeId,
          ...(projectId ? { projectId } : {}),
          ...(lang ? { lang } : {}),
        },
      };
    },
  },
  'project.gitStatus': {
    timeoutMs: 8000,
    build(params) {
      const projectId = typeof params.projectId === 'string' ? params.projectId.trim() : '';
      const cascadeId = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
      if (projectId && !PROJECT_ID_RE.test(projectId)) return { error: 'invalid_project_id' };
      if (cascadeId && !UUID_RE.test(cascadeId)) return { error: 'invalid_cascade_id' };
      if (!projectId && !cascadeId) return { error: 'project_or_cascade_required' };
      return { params: { ...(projectId ? { projectId } : {}), ...(cascadeId ? { cascadeId } : {}) } };
    },
  },
  'project.gitDiff': {
    timeoutMs: 10_000,
    build(params) {
      const projectId = typeof params.projectId === 'string' ? params.projectId.trim() : '';
      const cascadeId = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
      const commitHash = typeof params.commitHash === 'string' ? params.commitHash.trim() : '';
      const filePath = typeof params.filePath === 'string' ? params.filePath.trim() : '';
      if (projectId && !PROJECT_ID_RE.test(projectId)) return { error: 'invalid_project_id' };
      if (cascadeId && !UUID_RE.test(cascadeId)) return { error: 'invalid_cascade_id' };
      if (!projectId && !cascadeId) return { error: 'project_or_cascade_required' };
      if (commitHash && !COMMIT_HASH_RE.test(commitHash)) return { error: 'invalid_commit_hash' };
      if (filePath && (filePath.length > 512 || filePath.startsWith('-') || filePath.includes('\0'))) {
        return { error: 'invalid_file_path' };
      }
      if (!commitHash && !filePath) return { error: 'invalid_file_path' };
      return {
        params: {
          ...(projectId ? { projectId } : {}),
          ...(cascadeId ? { cascadeId } : {}),
          ...(commitHash ? { commitHash } : {}),
          ...(filePath ? { filePath } : {}),
        },
      };
    },
  },
  'studio.inbox': {
    timeoutMs: 10_000,
    build(params) {
      const projectId = typeof params.projectId === 'string' ? params.projectId.trim() : '';
      if (projectId && !PROJECT_ID_RE.test(projectId)) return { error: 'invalid_project_id' };
      // Never forward `force: true` from Remote clients to protect the 20s Git Layer cache (P1-1)
      return {
        params: {
          ...(projectId ? { projectId } : {}),
        },
      };
    },
  },
  'fs.listDirs': {
    timeoutMs: 6500,
    minRole: 'steer',
    build(params) {
      const dirPath = typeof params.dirPath === 'string' ? params.dirPath.trim() : '';
      if (dirPath.length > 512 || dirPath.includes('\0')) return { error: 'invalid_dir_path' };
      return { params: { ...(dirPath ? { dirPath } : {}) } };
    },
  },
});
const WRITE_METHODS = new Set(['convo.create', 'convo.send', 'convo.approve', 'convo.cancel', 'convo.resume', 'convo.compact', 'convo.annotate', 'opus.dismiss', 'models.select', 'project.create']);
const ROLE_RANK = Object.freeze({ observe: 0, steer: 1, admin: 2 });

function isSafeNonTurboPreset(preset) {
  if (typeof preset === 'boolean' || preset === null || preset === undefined) return false;
  if (typeof preset === 'string' && !/^\d+$/.test(preset.trim())) return false;
  const n = Number(preset);
  return n === 1 || n === 2;
}

function isTurboPreset(preset) {
  return !isSafeNonTurboPreset(preset);
}

function isAmbiguousWriteError(errCode) {
  if (!errCode || errCode === 'uds_unauthorized') return false;
  return (
    errCode === 'outcome_unknown' ||
    errCode === 'uds_timeout' ||
    errCode === 'uds_disconnected' ||
    errCode === 'uds_not_connected' ||
    errCode === 'uds_closed' ||
    errCode === 'uds_error' ||
    errCode === 'cdp_timeout' ||
    errCode === 'eval_timeout' ||
    /timeout|uds_|deadline_exceeded|target[_ ]closed|socket[_ ]closed|websocket[_ ]closed|host[_ ]disconnected/i.test(errCode)
  );
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

export function createWsServer({
  remoteDir = null,
  transportGuard,
  auth,
  udsClient,
  audit = null,
  fileTickets = null,
  companionBridge = null,
  helloTimeoutMs = 5000,
  tapDeactivateDelayMs = 30_000,
  pingIntervalMs = DEFAULT_PING_INTERVAL_MS,
  revocationCheckMs = DEFAULT_REVOCATION_CHECK_MS,
  maxWriteBufferBytes = DEFAULT_MAX_WRITE_BUFFER_BYTES,
  maxFrameBytes = MAX_FRAME_BYTES,
  maxRingSize = MAX_RING_SIZE,
  maxWritesPerMinute = DEFAULT_MAX_WRITES_PER_MINUTE,
  maxConcurrentWrites = DEFAULT_MAX_CONCURRENT_WRITES,
  idempotencyTtlMs = DEFAULT_IDEMPOTENCY_TTL_MS,
  now = Date.now,
  getActivePort = () => null,
} = {}) {
  const epoch = crypto.randomBytes(8).toString('hex');
  const paths = getRemotePaths(remoteDir);
  const writeIdempotencyFile = path.join(paths.remoteDir, 'write-idempotency.json');
  let seq = 0;
  const ring = [];
  const authenticatedClients = new Set();
  const allConnections = new Set();
  const watchRefCounts = new Map();
  const inFlightWritesByDevice = new Map();
  const writeTimestampsByDevice = new Map();
  const lastRateLimitAuditByDevice = new Map();
  const idempotencyInFlight = new Map();
  const idempotencyCache = new Map();
  let tapActive = false;
  let tapDeactivateTimer = null;
  let closed = false;
  let lastDevicesSig = '';

  function pruneIdempotencyCache() {
    const ts = now();
    for (const [k, entry] of idempotencyCache.entries()) {
      if (!entry || typeof entry !== 'object' || ts >= Number(entry.expiresAt || 0)) {
        idempotencyCache.delete(k);
      }
    }
    while (idempotencyCache.size > MAX_IDEMPOTENCY_ENTRIES) {
      const oldest = idempotencyCache.keys().next().value;
      if (oldest === undefined) break;
      idempotencyCache.delete(oldest);
    }
  }

  function loadIdempotencyCache() {
    const saved = readJsonSafe(writeIdempotencyFile, null);
    const entries = saved && typeof saved === 'object' && saved.entries && typeof saved.entries === 'object' ? saved.entries : null;
    if (!entries) return;
    const ts = now();
    for (const [k, entry] of Object.entries(entries)) {
      if (entry && typeof entry === 'object' && ts < Number(entry.expiresAt || 0)) {
        idempotencyCache.set(k, entry);
      }
    }
    pruneIdempotencyCache();
  }

  function persistIdempotencyCache() {
    pruneIdempotencyCache();
    try {
      writeJsonAtomic(writeIdempotencyFile, { entries: Object.fromEntries(idempotencyCache.entries()) }, { mode: 0o600, dirMode: 0o700 });
    } catch {}
  }

  loadIdempotencyCache();

  function clearTapDeactivateTimer() {
    if (tapDeactivateTimer) {
      clearTimeout(tapDeactivateTimer);
      tapDeactivateTimer = null;
    }
  }

  function deliverFrameToClient(client, frame) {
    if (client.closed) return;
    let outFrame = frame;
    if (client.watcherOnly && outFrame && typeof outFrame === 'object') {
      if (outFrame.kind === 'stream') return;
      if (outFrame.kind === 'summaries' && client.watcherConvoSigs) {
        const filtered = filterSummariesDeltaForWatcher(outFrame.data, client.watcherConvoSigs);
        if (!filtered) return;
        outFrame = { ...outFrame, data: filtered };
      }
    }
    if (client.bufferingWelcome) {
      if (client.welcomeBuffer.length < MAX_WELCOME_BUFFER_SIZE) {
        client.welcomeBuffer.push(outFrame);
      }
      return;
    }
    client.sendJson(outFrame);
  }

  function recordAndBroadcastTap(payload) {
    if (closed || !payload || typeof payload !== 'object') return;
    const kind = String(payload.kind || 'unknown');
    const ts = payload.ts ?? Date.now();
    const data = payload.data ?? null;

    // Stream chunks bypass the 512-entry replay ring so high-frequency streaming never evicts summary state
    if (kind === 'stream') {
      const streamFrame = { type: 'delta', epoch, kind, ts, data };
      for (const client of Array.from(authenticatedClients)) {
        deliverFrameToClient(client, streamFrame);
      }
      return;
    }

    seq += 1;
    const item = { seq, kind, ts, data };
    ring.push(item);
    while (ring.length > maxRingSize) {
      ring.shift();
    }
    const frame = { type: 'delta', epoch, seq: item.seq, kind: item.kind, ts: item.ts, data: item.data };
    for (const client of Array.from(authenticatedClients)) {
      deliverFrameToClient(client, frame);
    }
  }

  function checkClientActiveAndRole(client, liveDevice) {
    const did = client.device?.deviceId;
    if (!did || !liveDevice) {
      audit?.append('device_revoked_kicked', { deviceId: did, clientKey: client.clientKey });
      client.sendJson({ type: 'error', error: 'device_revoked' });
      client.close(4001, 'device_revoked');
      return null;
    }
    const prevRole = String(client.device?.role || 'observe');
    const nextRole = String(liveDevice.role || 'observe');
    const prevRank = ROLE_RANK[prevRole] ?? 0;
    const nextRank = ROLE_RANK[nextRole] ?? 0;
    if (nextRank < prevRank) {
      audit?.append('device_role_demoted_kicked', {
        deviceId: did,
        fromRole: prevRole,
        toRole: nextRole,
        clientKey: client.clientKey,
      });
      client.sendJson({ type: 'error', error: 'device_role_demoted' });
      client.close(4003, 'device_role_demoted');
      return null;
    }
    client.device.role = nextRole;
    if (nextRank > prevRank) {
      audit?.append('device_role_promoted', {
        deviceId: did,
        fromRole: prevRole,
        toRole: nextRole,
        clientKey: client.clientKey,
      });
      client.sendJson({ type: 'role_changed', role: nextRole });
    }
    return liveDevice;
  }

  function verifyClientDeviceLive(client) {
    const did = client.device?.deviceId;
    if (!did) return checkClientActiveAndRole(client, null);
    let live = null;
    if (typeof auth.getActiveDevice === 'function') {
      live = auth.getActiveDevice(did);
    } else if (typeof auth.isDeviceActive === 'function') {
      if (auth.isDeviceActive(did)) {
        const devs = readDevices({ remoteDir: paths.remoteDir });
        live = devs.find((d) => d.deviceId === did && !d.revokedAt) || client.device;
      }
    } else {
      live = client.device;
    }
    return checkClientActiveAndRole(client, live);
  }

  function kickRevokedClients(forceRead = false) {
    if (closed || authenticatedClients.size === 0) return;
    try {
      const st = fs.statSync(paths.devicesFile, { throwIfNoEntry: false });
      const sig = st ? `${st.size}:${Math.floor(st.mtimeMs)}` : 'missing';
      if (!forceRead && sig === lastDevicesSig) return;
      lastDevicesSig = sig;
    } catch {
      if (!forceRead) return;
    }

    const devices = readDevices({ remoteDir: paths.remoteDir });
    const activeById = new Map(devices.filter((d) => !d.revokedAt).map((d) => [d.deviceId, d]));
    for (const client of Array.from(authenticatedClients)) {
      const did = client.device?.deviceId;
      checkClientActiveAndRole(client, did ? activeById.get(did) || null : null);
    }
  }

  let dirWatcher = null;
  try {
    ensureRemoteDir(paths.remoteDir, 0o700);
    dirWatcher = fs.watch(paths.remoteDir, { persistent: false }, (_evType, filename) => {
      if (!filename || filename === path.basename(paths.devicesFile)) {
        kickRevokedClients(true);
      }
    });
    dirWatcher.on('error', () => {});
  } catch {
    dirWatcher = null;
  }

  const revocationTimer =
    revocationCheckMs > 0
      ? setInterval(() => {
          kickRevokedClients(false);
        }, revocationCheckMs)
      : null;
  revocationTimer?.unref?.();

  const pingTimer =
    pingIntervalMs > 0
      ? setInterval(() => {
          if (closed) return;
          for (const client of Array.from(allConnections)) {
            client.sendServerPing();
          }
        }, pingIntervalMs)
      : null;
  pingTimer?.unref?.();

  const unsubTap = udsClient?.onTap?.(recordAndBroadcastTap) || (() => {});
  const unsubConnect =
    udsClient?.onConnect?.(() => {
      if (closed || authenticatedClients.size === 0) return;
      tapActive = true;
      udsClient.request('tap.setActive', { active: true }).catch(() => {});
      for (const cid of watchRefCounts.keys()) {
        udsClient.request('convo.watch', { cascadeId: cid, watch: true }).catch(() => {});
      }
    }) || (() => {});

  function activateTapIfNeeded() {
    clearTapDeactivateTimer();
    if (!tapActive) {
      tapActive = true;
      udsClient?.request('tap.setActive', { active: true }).catch(() => {});
    }
  }

  function scheduleTapDeactivateIfIdle() {
    if (authenticatedClients.size > 0 || tapDeactivateTimer || !tapActive) return;
    tapDeactivateTimer = setTimeout(() => {
      tapDeactivateTimer = null;
      if (!closed && authenticatedClients.size === 0 && tapActive) {
        tapActive = false;
        udsClient?.request('tap.setActive', { active: false }).catch(() => {});
      }
    }, tapDeactivateDelayMs);
    tapDeactivateTimer.unref?.();
  }

  function releaseClientWatches(client) {
    for (const cid of client.watchedCids) {
      const nextCount = (watchRefCounts.get(cid) || 1) - 1;
      if (nextCount <= 0) {
        watchRefCounts.delete(cid);
        udsClient?.request('convo.watch', { cascadeId: cid, watch: false }).catch(() => {});
      } else {
        watchRefCounts.set(cid, nextCount);
      }
    }
    client.watchedCids.clear();
  }

  async function sendInitialSync(client, { lastSeq, lastEpoch }) {
    const canReplay =
      Boolean(lastEpoch) &&
      lastEpoch === epoch &&
      typeof lastSeq === 'number' &&
      Number.isInteger(lastSeq) &&
      lastSeq > 0 &&
      ring.length > 0 &&
      lastSeq >= ring[0].seq - 1 &&
      lastSeq <= seq;

    if (canReplay) {
      const seq0 = seq;
      client.bufferingWelcome = true;
      client.welcomeBuffer = [];
      authenticatedClients.add(client);
      activateTapIfNeeded();
      const items = ring.filter((it) => it.seq > lastSeq && it.seq <= seq0);
      let health = null;
      if (udsClient) {
        try {
          health = await udsClient.request('bridge.health', {}, { timeoutMs: 2500 });
        } catch {
          health = null;
        }
      }
      if (client.closed) {
        client.bufferingWelcome = false;
        client.welcomeBuffer = [];
        return;
      }
      client.sendJson({ type: 'deltas', epoch, seq: seq0, items, ...(health ? { health } : {}) });
      const buffered = client.welcomeBuffer;
      client.bufferingWelcome = false;
      client.welcomeBuffer = [];
      for (const frame of buffered) {
        if (client.closed) break;
        if (frame.kind === 'stream' || (typeof frame.seq === 'number' && frame.seq > seq0)) {
          client.sendJson(frame);
        }
      }
      return;
    }

    // Record seq0 and buffer concurrent tap deltas while convo.list is in flight (zero-race snapshot sync)
    const seq0 = seq;
    client.bufferingWelcome = true;
    client.welcomeBuffer = [];
    authenticatedClients.add(client);
    activateTapIfNeeded();

    const [healthRes, listRes] = await Promise.allSettled([
      udsClient ? udsClient.request('bridge.health', {}, { timeoutMs: 5000 }) : Promise.reject(new Error('no_uds')),
      udsClient ? udsClient.request('convo.list', {}, { timeoutMs: 5000 }) : Promise.reject(new Error('no_uds')),
    ]);

    if (client.closed) {
      client.bufferingWelcome = false;
      client.welcomeBuffer = [];
      return;
    }

    const listPayload = listRes.status === 'fulfilled' && listRes.value ? listRes.value : null;
    let health =
      healthRes.status === 'fulfilled' && healthRes.value
        ? healthRes.value
        : { ok: false, hostAttached: false, capabilities: {}, globalPreset: null };
    if (listPayload?.source === 'cdp' && !health.hostAttached) {
      health = {
        ...health,
        ok: true,
        hostAttached: true,
        ...(health.globalPreset == null && listPayload.globalPreset !== undefined
          ? { globalPreset: listPayload.globalPreset }
          : {}),
      };
    }
    const conversations = Array.isArray(listPayload?.conversations) ? listPayload.conversations : [];
    if (client.watcherOnly && client.watcherConvoSigs) {
      seedWatcherConvoSigs(client.watcherConvoSigs, conversations);
    }

    client.sendJson({
      type: 'welcome',
      epoch,
      seq: seq0,
      deviceRole: client.device?.role || 'observe',
      gatewayFingerprint: auth.gatewayFingerprint,
      health,
      conversations,
      ...(Array.isArray(listPayload?.projects) && listPayload.projects.length > 0 ? { projects: listPayload.projects } : {}),
      ...(listPayload?.projectSortMode ? { projectSortMode: listPayload.projectSortMode } : {}),
    });

    const buffered = client.welcomeBuffer;
    client.bufferingWelcome = false;
    client.welcomeBuffer = [];
    for (const frame of buffered) {
      if (client.closed) break;
      if (frame.kind === 'stream' || (typeof frame.seq === 'number' && frame.seq > seq0)) {
        client.sendJson(frame);
      }
    }
  }

  function checkAndRecordWriteRate(deviceId) {
    const ts = now();
    const cutoff = ts - 60_000;
    const prev = (writeTimestampsByDevice.get(deviceId) || []).filter((t) => t > cutoff);
    if (prev.length >= maxWritesPerMinute) {
      writeTimestampsByDevice.set(deviceId, prev);
      return false;
    }
    prev.push(ts);
    writeTimestampsByDevice.set(deviceId, prev);
    return true;
  }

  function auditRateLimitedWrite(deviceId, method, clientKey) {
    const ts = now();
    const lastAt = lastRateLimitAuditByDevice.get(deviceId) || 0;
    if (ts - lastAt >= 15_000) {
      lastRateLimitAuditByDevice.set(deviceId, ts);
      audit?.append('ws_write_rate_limited', { deviceId, method, clientKey });
    }
  }

  function validateGatewayMedia(rawMedia) {
    if (rawMedia === undefined || rawMedia === null) return { ok: true, media: [], hashes: [] };
    if (!Array.isArray(rawMedia)) return { ok: false, error: 'invalid_media' };
    if (rawMedia.length > MAX_MEDIA_ITEMS) return { ok: false, error: 'too_many_media_items' };
    let totalLen = 0;
    const media = [];
    const hashes = [];
    for (const item of rawMedia) {
      if (!item || typeof item !== 'object') return { ok: false, error: 'invalid_media_item' };
      const mimeType = typeof item.mimeType === 'string' ? item.mimeType.trim().toLowerCase() : '';
      if (!ALLOWED_MEDIA_MIMES.has(mimeType)) return { ok: false, error: 'unsupported_media_mime' };
      const dataBase64 = typeof item.dataBase64 === 'string' ? item.dataBase64.trim() : '';
      if (!dataBase64 || dataBase64.length > MAX_MEDIA_B64_ITEM || !BASE64_RE.test(dataBase64)) {
        return { ok: false, error: 'invalid_media_data' };
      }
      totalLen += dataBase64.length;
      if (totalLen > MAX_MEDIA_B64_TOTAL) return { ok: false, error: 'media_payload_too_large' };
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 128) : 'remote-image.png';
      media.push({ name, mimeType, dataBase64 });
      hashes.push(sha256Hex(`${mimeType}:${name}:${dataBase64}`));
    }
    return { ok: true, media, hashes };
  }

  function validateAndBuildWriteSpec(method, params) {
    const cascadeId = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
    if (method === 'models.select' || method === 'convo.create' || method === 'project.create') {
      if (cascadeId && !UUID_RE.test(cascadeId)) {
        return { ok: false, error: 'invalid_cascade_id' };
      }
    } else if (!UUID_RE.test(cascadeId)) {
      return { ok: false, error: 'invalid_cascade_id' };
    }
    const rawKey = typeof params.idempotencyKey === 'string' ? params.idempotencyKey.trim() : '';
    if (
      method === 'convo.create' ||
      method === 'convo.send' ||
      method === 'convo.approve' ||
      method === 'convo.resume' ||
      method === 'convo.compact' ||
      method === 'convo.annotate' ||
      method === 'opus.dismiss' ||
      method === 'models.select' ||
      method === 'project.create'
    ) {
      if (!rawKey || !IDEMPOTENCY_KEY_RE.test(rawKey)) {
        return { ok: false, error: 'invalid_idempotency_key' };
      }
    } else if (rawKey && !IDEMPOTENCY_KEY_RE.test(rawKey)) {
      return { ok: false, error: 'invalid_idempotency_key' };
    }

    if (method === 'project.create') {
      const name = typeof params.name === 'string' ? params.name.replace(/[\r\n\0]+/g, ' ').trim() : '';
      const folderPath = typeof params.folderPath === 'string' ? params.folderPath.trim() : '';
      const createSubdir = typeof params.createSubdir === 'string' ? params.createSubdir.trim() : '';
      if (!name || name.length > 80) return { ok: false, error: 'invalid_project_name' };
      if (!folderPath || folderPath.length > 512 || folderPath.includes('\0')) return { ok: false, error: 'invalid_folder_path' };
      if (createSubdir.length > 80 || /[<>:"/\\|?*\x00-\x1f]/.test(createSubdir)) return { ok: false, error: 'invalid_subdir_name' };
      return {
        ok: true,
        cascadeId: '',
        idempotencyKey: rawKey,
        payloadHash: sha256Hex(JSON.stringify(['project.create', name, folderPath, createSubdir])),
        rpcParams: { name, folderPath, ...(createSubdir ? { createSubdir } : {}) },
        auditMeta: { name, folderPath, createSubdir },
      };
    }

    if (method === 'convo.create') {
      if (typeof params.text !== 'string') return { ok: false, error: 'invalid_text' };
      const text = params.text;
      if (!text.trim() || text.length > MAX_WRITE_TEXT_CHARS) {
        return { ok: false, error: 'invalid_text_length' };
      }
      const projectId = typeof params.projectId === 'string' ? params.projectId.trim() : '';
      if (projectId && !PROPOSAL_ID_RE.test(projectId) && !/^[A-Za-z0-9._:-]{1,128}$/.test(projectId)) {
        return { ok: false, error: 'invalid_project_id' };
      }
      return {
        ok: true,
        cascadeId: '',
        idempotencyKey: rawKey,
        payloadHash: sha256Hex(JSON.stringify(['convo.create', projectId, text])),
        rpcParams: {
          text,
          ...(projectId ? { projectId } : {}),
          turboWriteConfirmed: Boolean(params.turboWriteConfirmed),
        },
        auditMeta: {
          projectId,
          textSha256: sha256Hex(text),
          textLen: text.length,
        },
      };
    }

    if (method === 'convo.send') {
      if (typeof params.text !== 'string') return { ok: false, error: 'invalid_text' };
      const text = params.text;
      const mediaCheck = validateGatewayMedia(params.media);
      if (!mediaCheck.ok) return { ok: false, error: mediaCheck.error };
      if ((!text.trim() && mediaCheck.media.length === 0) || text.length > MAX_WRITE_TEXT_CHARS) {
        return { ok: false, error: 'invalid_text_length' };
      }
      return {
        ok: true,
        cascadeId,
        idempotencyKey: rawKey,
        payloadHash: sha256Hex(JSON.stringify(['convo.send', cascadeId, text, mediaCheck.hashes])),
        rpcParams: {
          cascadeId,
          text,
          ...(mediaCheck.media.length ? { media: mediaCheck.media } : {}),
          turboWriteConfirmed: Boolean(params.turboWriteConfirmed),
        },
        auditMeta: {
          cascadeId,
          textSha256: sha256Hex(text),
          textLen: text.length,
          mediaCount: mediaCheck.media.length,
        },
      };
    }

    if (method === 'models.select') {
      const model = params.model;
      const validModel =
        (typeof model === 'number' && Number.isFinite(model)) ||
        (typeof model === 'string' && model.trim().length > 0 && model.trim().length <= 128);
      if (!validModel) return { ok: false, error: 'invalid_model' };

      const hasPlanner =
        params.plannerModel !== undefined && params.plannerModel !== null && params.plannerModel !== '';
      const plannerModel = hasPlanner ? params.plannerModel : null;
      if (hasPlanner) {
        const validPlanner =
          (typeof plannerModel === 'number' && Number.isFinite(plannerModel)) ||
          (typeof plannerModel === 'string' && plannerModel.trim().length > 0 && plannerModel.trim().length <= 128);
        if (!validPlanner) return { ok: false, error: 'invalid_planner_model' };
      }
      const customLabel = typeof params.customLabel === 'string' ? params.customLabel.trim().slice(0, 128) : '';
      return {
        ok: true,
        cascadeId,
        idempotencyKey: rawKey,
        payloadHash: sha256Hex(JSON.stringify(['models.select', cascadeId, model, plannerModel, customLabel])),
        rpcParams: {
          ...(cascadeId ? { cascadeId } : {}),
          model,
          ...(hasPlanner ? { plannerModel } : {}),
          ...(customLabel ? { customLabel } : {}),
        },
        auditMeta: {
          ...(cascadeId ? { cascadeId } : {}),
          model: String(model),
        },
      };
    }

    if (method === 'convo.approve') {
      const decision = params.decision;
      const validDecision =
        decision === 'allow_once' ||
        decision === 'deny' ||
        decision === 'answer_question' ||
        decision === 'cancel_question';
      if (!validDecision) {
        return { ok: false, error: 'invalid_decision' };
      }
      const stepIndex = params.stepIndex;
      if (!Number.isInteger(stepIndex) || stepIndex < 0) {
        return { ok: false, error: 'invalid_step_index' };
      }
      const waitingStepHash = typeof params.waitingStepHash === 'string' ? params.waitingStepHash.trim().toLowerCase() : '';
      if (!WAITING_HASH_RE.test(waitingStepHash)) {
        return { ok: false, error: 'invalid_waiting_step_hash' };
      }
      let answers;
      if (decision === 'answer_question') {
        if (!Array.isArray(params.answers) || params.answers.length === 0 || params.answers.length > 12) {
          return { ok: false, error: 'invalid_answers' };
        }
        answers = [];
        for (const item of params.answers) {
          if (!item || typeof item !== 'object') return { ok: false, error: 'invalid_answers' };
          const sel = Array.isArray(item.selectedOptionIds)
            ? item.selectedOptionIds.slice(0, 20).map((x) => String(x || '').trim()).filter(Boolean)
            : [];
          const writeIn = typeof item.writeInResponse === 'string' ? item.writeInResponse.trim().slice(0, 2000) : '';
          answers.push({ selectedOptionIds: sel, writeInResponse: writeIn, skipped: Boolean(item.skipped) });
        }
      }
      const rpcParams = { cascadeId, stepIndex, waitingStepHash, decision };
      if (answers) rpcParams.answers = answers;
      return {
        ok: true,
        cascadeId,
        idempotencyKey: rawKey,
        payloadHash: sha256Hex(JSON.stringify(['convo.approve', cascadeId, stepIndex, waitingStepHash, decision, answers || null])),
        rpcParams,
        auditMeta: { cascadeId, stepIndex, waitingStepHash, decision, answerCount: answers ? answers.length : 0 },
      };
    }

    if (method === 'convo.resume') {
      const expectedLastIdx = params.expectedLastIdx;
      if (!Number.isInteger(expectedLastIdx) || expectedLastIdx < 0) {
        return { ok: false, error: 'invalid_expected_last_idx' };
      }
      return {
        ok: true,
        cascadeId,
        idempotencyKey: rawKey,
        payloadHash: sha256Hex(JSON.stringify(['convo.resume', cascadeId, expectedLastIdx])),
        rpcParams: {
          cascadeId,
          expectedLastIdx,
          turboWriteConfirmed: Boolean(params.turboWriteConfirmed),
        },
        auditMeta: { cascadeId, expectedLastIdx },
      };
    }

    if (method === 'convo.compact') {
      return {
        ok: true,
        cascadeId,
        idempotencyKey: rawKey,
        payloadHash: sha256Hex(JSON.stringify(['convo.compact', cascadeId])),
        rpcParams: { cascadeId },
        auditMeta: { cascadeId },
      };
    }

    if (method === 'convo.annotate') {
      const rawPatch = params.patch && typeof params.patch === 'object' && !Array.isArray(params.patch) ? params.patch : null;
      if (!rawPatch) return { ok: false, error: 'invalid_annotation_patch' };
      const patch = {};
      if (typeof rawPatch.pinned === 'boolean') patch.pinned = rawPatch.pinned;
      if (typeof rawPatch.archived === 'boolean') patch.archived = rawPatch.archived;
      if (typeof rawPatch.title === 'string') {
        const clean = rawPatch.title.replace(/[\r\n]+/g, ' ').trim().slice(0, 160);
        if (!clean) return { ok: false, error: 'invalid_title' };
        patch.title = clean;
      }
      if (Object.keys(patch).length === 0) return { ok: false, error: 'invalid_annotation_patch' };
      return {
        ok: true,
        cascadeId,
        idempotencyKey: rawKey,
        payloadHash: sha256Hex(JSON.stringify(['convo.annotate', cascadeId, patch])),
        rpcParams: { cascadeId, patch },
        auditMeta: { cascadeId, fields: Object.keys(patch) },
      };
    }

    if (method === 'opus.dismiss') {
      const proposalId = typeof params.proposalId === 'string' ? params.proposalId.trim() : '';
      if (!PROPOSAL_ID_RE.test(proposalId)) {
        return { ok: false, error: 'invalid_proposal_id' };
      }
      const ts = Number.isFinite(Number(params.ts)) && Number(params.ts) > 0 ? Number(params.ts) : undefined;
      return {
        ok: true,
        cascadeId,
        idempotencyKey: rawKey,
        payloadHash: sha256Hex(JSON.stringify(['opus.dismiss', cascadeId, proposalId, ts ?? 0])),
        rpcParams: { cascadeId, proposalId, ...(ts ? { ts } : {}) },
        auditMeta: { cascadeId, proposalId },
      };
    }

    const killBackgroundTasks = Boolean(params.killBackgroundTasks);
    return {
      ok: true,
      cascadeId,
      idempotencyKey: rawKey,
      payloadHash: sha256Hex(JSON.stringify(['convo.cancel', cascadeId, killBackgroundTasks])),
      rpcParams: { cascadeId, killBackgroundTasks },
      auditMeta: { cascadeId, killBackgroundTasks },
    };
  }

  async function handleWriteRpc(client, reqId, method, params, liveDevice) {
    const deviceId = liveDevice.deviceId;
    const role = String(liveDevice.role || 'observe');
    if ((ROLE_RANK[role] ?? 0) < ROLE_RANK.steer) {
      if (!checkAndRecordWriteRate(deviceId)) {
        auditRateLimitedWrite(deviceId, method, client.clientKey);
        if (!client.closed) {
          client.sendJson({ type: 'res', reqId, ok: false, error: 'write_rate_limited' });
        }
        return;
      }
      audit?.append('ws_write_forbidden_role', {
        deviceId,
        role,
        method,
        clientKey: client.clientKey,
      });
      if (!client.closed) {
        client.sendJson({ type: 'res', reqId, ok: false, error: 'forbidden_role_observe' });
      }
      return;
    }

    const spec = validateAndBuildWriteSpec(method, params);
    if (!spec.ok) {
      if (!checkAndRecordWriteRate(deviceId)) {
        auditRateLimitedWrite(deviceId, method, client.clientKey);
        if (!client.closed) {
          client.sendJson({ type: 'res', reqId, ok: false, error: 'write_rate_limited' });
        }
        return;
      }
      if (!client.closed) {
        client.sendJson({ type: 'res', reqId, ok: false, error: spec.error });
      }
      return;
    }

    const cacheKey = spec.idempotencyKey ? `${deviceId}:${method}:${spec.idempotencyKey}` : '';
    if (cacheKey) {
      pruneIdempotencyCache();
      const cached = idempotencyCache.get(cacheKey);
      if (cached && now() < Number(cached.expiresAt || 0)) {
        if (!cached.payloadHash || cached.payloadHash !== spec.payloadHash) {
          if (!client.closed) {
            client.sendJson({ type: 'res', reqId, ok: false, error: 'idempotency_key_conflict' });
          }
          return;
        }
        if (!client.closed) {
          client.sendJson({
            type: 'res',
            reqId,
            ok: Boolean(cached.ok),
            ...(cached.ok ? { result: cached.result } : { error: cached.error }),
            replayed: true,
          });
        }
        return;
      }
      const existingFlight = idempotencyInFlight.get(cacheKey);
      if (existingFlight) {
        if (existingFlight.payloadHash !== spec.payloadHash) {
          if (!client.closed) {
            client.sendJson({ type: 'res', reqId, ok: false, error: 'idempotency_key_conflict' });
          }
          return;
        }
        const outcome = await existingFlight.promise;
        if (!client.closed) {
          client.sendJson({
            type: 'res',
            reqId,
            ok: Boolean(outcome.ok),
            ...(outcome.ok ? { result: outcome.result } : { error: outcome.error }),
            replayed: true,
          });
        }
        return;
      }
    }

    const currentInFlight = inFlightWritesByDevice.get(deviceId) || 0;
    if (currentInFlight >= maxConcurrentWrites) {
      if (!client.closed) {
        client.sendJson({ type: 'res', reqId, ok: false, error: 'too_many_concurrent_writes' });
      }
      return;
    }

    if (!checkAndRecordWriteRate(deviceId)) {
      auditRateLimitedWrite(deviceId, method, client.clientKey);
      if (!client.closed) {
        client.sendJson({ type: 'res', reqId, ok: false, error: 'write_rate_limited' });
      }
      return;
    }

    // Synchronously reserve concurrency slot and in-flight key BEFORE any await
    inFlightWritesByDevice.set(deviceId, currentInFlight + 1);
    const execPromise = (async () => {
      try {
        if (method === 'convo.create' || method === 'convo.send' || method === 'convo.resume') {
          const health = await udsClient.request('bridge.health', {}, { timeoutMs: 2000 }).catch(() => null);
          const stillLive = verifyClientDeviceLive(client);
          if (!stillLive) {
            return { ok: false, error: 'device_revoked' };
          }
          if ((ROLE_RANK[String(stillLive.role || 'observe')] ?? 0) < ROLE_RANK.steer) {
            return { ok: false, error: 'forbidden_role_observe' };
          }
          if (!health || isTurboPreset(health.globalPreset)) {
            if (spec.rpcParams.turboWriteConfirmed !== true) {
              audit?.append('ws_send_rejected_turbo', {
                deviceId,
                cascadeId: spec.cascadeId,
                method,
                globalPreset: health?.globalPreset ?? null,
              });
              return { ok: false, error: 'turbo_write_confirmation_required' };
            }
          }
        }

        const timeoutMs =
          method === 'convo.create' || method === 'convo.send' || method === 'convo.resume'
            ? 20_000
            : method === 'convo.approve'
              ? 18_000
              : method === 'models.select'
                ? 12_000
                : method === 'opus.dismiss'
                  ? 10_000
                  : 15_000;
        const result = await udsClient.request(method, spec.rpcParams, { timeoutMs, write: true });
        audit?.append('remote_write', {
          deviceId,
          role,
          method,
          ...spec.auditMeta,
          ok: true,
        });
        const outcome = { ok: true, result };
        if (cacheKey) {
          idempotencyCache.set(cacheKey, {
            ...outcome,
            payloadHash: spec.payloadHash,
            createdAt: now(),
            expiresAt: now() + idempotencyTtlMs,
          });
          persistIdempotencyCache();
        }
        return outcome;
      } catch (err) {
        const errCode = String(err?.code || err?.message || 'uds_error');
        if (isAmbiguousWriteError(errCode)) {
          audit?.append('remote_write', {
            deviceId,
            role,
            method,
            ...spec.auditMeta,
            ok: false,
            error: 'outcome_unknown',
            originalError: errCode,
          });
          const outcome = { ok: false, error: 'outcome_unknown' };
          if (cacheKey) {
            idempotencyCache.set(cacheKey, {
              ...outcome,
              payloadHash: spec.payloadHash,
              createdAt: now(),
              expiresAt: now() + idempotencyTtlMs,
            });
            persistIdempotencyCache();
          }
          return outcome;
        }

        audit?.append('remote_write', {
          deviceId,
          role,
          method,
          ...spec.auditMeta,
          ok: false,
          error: errCode,
        });
        const outcome = { ok: false, error: errCode };
        const deterministicFailure =
          errCode === 'waiting_step_mismatch' ||
          errCode === 'unsupported_interaction_case' ||
          errCode === 'resume_state_changed';
        if (cacheKey && deterministicFailure) {
          idempotencyCache.set(cacheKey, {
            ...outcome,
            payloadHash: spec.payloadHash,
            createdAt: now(),
            expiresAt: now() + idempotencyTtlMs,
          });
          persistIdempotencyCache();
        }
        return outcome;
      }
    })().finally(() => {
      const cur = inFlightWritesByDevice.get(deviceId) || 1;
      if (cur <= 1) inFlightWritesByDevice.delete(deviceId);
      else inFlightWritesByDevice.set(deviceId, cur - 1);
      if (cacheKey) idempotencyInFlight.delete(cacheKey);
    });

    if (cacheKey) {
      idempotencyInFlight.set(cacheKey, { promise: execPromise, payloadHash: spec.payloadHash });
    }

    const outcome = await execPromise;
    if (!client.closed) {
      client.sendJson({
        type: 'res',
        reqId,
        ok: Boolean(outcome.ok),
        ...(outcome.ok ? { result: outcome.result } : { error: outcome.error }),
      });
    }
  }

  async function handleAuthenticatedMessage(client, msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      client.sendJson({ type: 'error', error: 'invalid_message_json' });
      return;
    }

    if (msg.type === 'ping') {
      client.markAlive();
      client.sendJson({ type: 'pong', ts: typeof msg.ts === 'number' && Number.isFinite(msg.ts) ? msg.ts : now() });
      return;
    }

    if (msg.type === 'pong') {
      client.markAlive();
      return;
    }

    // Re-check both revocation and live role demotion before processing any RPC request
    const liveDevice = verifyClientDeviceLive(client);
    if (!liveDevice) {
      return;
    }

    if (msg.type === 'companion.res' && companionBridge && client.companionCapable) {
      companionBridge.handleClientResponse(client, msg);
      return;
    }

    if (msg.type !== 'req') {
      client.sendJson({ type: 'error', error: 'unsupported_message_type' });
      return;
    }

    const reqId = msg.reqId;
    if (reqId === undefined || reqId === null || (typeof reqId !== 'string' && typeof reqId !== 'number')) {
      client.sendJson({ type: 'error', error: 'missing_req_id' });
      return;
    }

    const method = typeof msg.method === 'string' ? msg.method.trim() : '';
    const params = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? msg.params : {};

    if (client.watcherOnly) {
      client.sendJson({ type: 'res', reqId, ok: false, error: 'watcher_read_only' });
      return;
    }

    if (method === 'watcher.bind') {
      if (typeof auth.bindWatcherKey !== 'function') {
        client.sendJson({ type: 'res', reqId, ok: false, error: 'watcher_bind_unsupported' });
        return;
      }
      const bindRes = await auth.bindWatcherKey(liveDevice.deviceId, params.publicKeyJwk);
      client.sendJson({
        type: 'res',
        reqId,
        ok: Boolean(bindRes?.ok),
        ...(bindRes?.ok ? { result: { bound: true } } : { error: bindRes?.error || 'watcher_bind_failed' }),
      });
      return;
    }

    if (WRITE_METHODS.has(method)) {
      await handleWriteRpc(client, reqId, method, params, liveDevice);
      return;
    }

    if (!READ_METHODS.has(method)) {
      audit?.append('ws_forbidden_method', {
        deviceId: client.device?.deviceId,
        method,
        clientKey: client.clientKey,
      });
      client.sendJson({
        type: 'res',
        reqId,
        ok: false,
        error: 'method_not_supported',
      });
      return;
    }

    const readSpec = READ_PASSTHROUGH_SPECS[method];
    if (readSpec) {
      if (readSpec.minRole && (ROLE_RANK[liveDevice.role] ?? 0) < (ROLE_RANK[readSpec.minRole] ?? 0)) {
        client.sendJson({ type: 'res', reqId, ok: false, error: 'forbidden_role_observe' });
        return;
      }
      const built = readSpec.build(params);
      if (built.error) {
        client.sendJson({ type: 'res', reqId, ok: false, error: built.error });
        return;
      }
      try {
        const result = await udsClient.request(method, built.params, { timeoutMs: readSpec.timeoutMs });
        if (!client.closed) client.sendJson({ type: 'res', reqId, ok: true, result });
      } catch (err) {
        if (!client.closed) {
          client.sendJson({ type: 'res', reqId, ok: false, error: err?.code || err?.message || 'uds_error' });
        }
      }
      return;
    }

    if (method === 'file.downloadTicket' || method === 'file.uploadTicket') {
      if (!fileTickets) {
        client.sendJson({ type: 'res', reqId, ok: false, error: 'file_transfer_unavailable' });
        return;
      }
      const isUpload = method === 'file.uploadTicket';
      if (isUpload) {
        if ((ROLE_RANK[liveDevice.role] ?? 0) < ROLE_RANK.steer) {
          client.sendJson({ type: 'res', reqId, ok: false, error: 'forbidden_role_observe' });
          return;
        }
        if (!checkAndRecordWriteRate(liveDevice.deviceId)) {
          auditRateLimitedWrite(liveDevice.deviceId, method, client.clientKey);
          client.sendJson({ type: 'res', reqId, ok: false, error: 'write_rate_limited' });
          return;
        }
      }
      if (typeof fileTickets.countForDevice === 'function' && fileTickets.countForDevice(liveDevice.deviceId) >= MAX_TICKETS_PER_DEVICE) {
        client.sendJson({ type: 'res', reqId, ok: false, error: 'too_many_file_tickets' });
        return;
      }
      const cid = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
      if ((isUpload && !UUID_RE.test(cid)) || (cid && !UUID_RE.test(cid))) {
        client.sendJson({ type: 'res', reqId, ok: false, error: 'invalid_cascade_id' });
        return;
      }
      try {
        if (isUpload) {
          const fileName = typeof params.fileName === 'string' ? params.fileName.trim().slice(0, 180) : '';
          const mimeType = typeof params.mimeType === 'string' ? params.mimeType.trim().slice(0, 128) : '';
          const sizeBytes = Number(params.sizeBytes);
          const prep = await udsClient.request(
            'file.prepareUpload',
            { cascadeId: cid, fileName, mimeType, sizeBytes },
            { timeoutMs: 6500, write: true }
          );
          const ticket = fileTickets.issue('upload', { ...prep, deviceId: liveDevice.deviceId }, 120_000);
          if (!ticket) {
            if (!client.closed) client.sendJson({ type: 'res', reqId, ok: false, error: 'too_many_file_tickets' });
            return;
          }
          if (!client.closed) {
            client.sendJson({
              type: 'res',
              reqId,
              ok: true,
              result: { ok: true, ticket, url: `/api/files/upload?ticket=${encodeURIComponent(ticket)}`, fileName: prep.fileName, mimeType: prep.mimeType, maxBytes: prep.maxBytes },
            });
          }
        } else {
          const filePath = typeof params.filePath === 'string' ? params.filePath.trim() : '';
          if (!filePath || filePath.length > 1024 || filePath.includes('\0')) {
            client.sendJson({ type: 'res', reqId, ok: false, error: 'invalid_file_path' });
            return;
          }
          const resolved = await udsClient.request('file.resolveDownload', { ...(cid ? { cascadeId: cid } : {}), filePath }, { timeoutMs: 6500 });
          if ((ROLE_RANK[liveDevice.role] ?? 0) < ROLE_RANK.steer && resolved?.scope !== 'brain') {
            if (!client.closed) client.sendJson({ type: 'res', reqId, ok: false, error: 'forbidden_role_observe' });
            return;
          }
          const ticket = fileTickets.issue('download', { ...resolved, maxBytes: 30 * 1024 * 1024, deviceId: liveDevice.deviceId }, 60_000);
          if (!ticket) {
            if (!client.closed) client.sendJson({ type: 'res', reqId, ok: false, error: 'too_many_file_tickets' });
            return;
          }
          if (!client.closed) {
            client.sendJson({
              type: 'res',
              reqId,
              ok: true,
              result: { ok: true, ticket, url: `/api/files/download?ticket=${encodeURIComponent(ticket)}`, fileName: resolved.fileName, mimeType: resolved.mimeType, bytes: resolved.bytes },
            });
          }
        }
      } catch (err) {
        if (!client.closed) {
          client.sendJson({ type: 'res', reqId, ok: false, error: err?.code || err?.message || 'uds_error' });
        }
      }
      return;
    }

    if (method === 'convo.list') {
      try {
        const result = await udsClient.request('convo.list', {
          includeSubagents: Boolean(params.includeSubagents),
        });
        if (!client.closed) client.sendJson({ type: 'res', reqId, ok: true, result });
      } catch (err) {
        if (!client.closed) {
          client.sendJson({ type: 'res', reqId, ok: false, error: err?.code || err?.message || 'uds_error' });
        }
      }
      return;
    }

    if (method === 'convo.snapshot') {
      const cascadeId = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
      if (!UUID_RE.test(cascadeId)) {
        client.sendJson({ type: 'res', reqId, ok: false, error: 'invalid_cascade_id' });
        return;
      }
      const reqParams = { cascadeId };
      if (Number.isInteger(params.beforeIdx) && params.beforeIdx >= 0) {
        reqParams.beforeIdx = params.beforeIdx;
      }
      if (Number.isInteger(params.limit) && params.limit >= 10 && params.limit <= 200) {
        reqParams.limit = params.limit;
      }
      try {
        const result = await udsClient.request('convo.snapshot', reqParams);
        if (!client.closed) client.sendJson({ type: 'res', reqId, ok: true, result });
      } catch (err) {
        if (!client.closed) {
          client.sendJson({ type: 'res', reqId, ok: false, error: err?.code || err?.message || 'uds_error' });
        }
      }
      return;
    }

    if (method === 'convo.resumeState') {
      const cascadeId = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
      if (!UUID_RE.test(cascadeId)) {
        client.sendJson({ type: 'res', reqId, ok: false, error: 'invalid_cascade_id' });
        return;
      }
      try {
        const result = await udsClient.request('convo.resumeState', { cascadeId }, { timeoutMs: 6500 });
        if (!client.closed) client.sendJson({ type: 'res', reqId, ok: true, result });
      } catch (err) {
        if (!client.closed) {
          client.sendJson({ type: 'res', reqId, ok: false, error: err?.code || err?.message || 'uds_error' });
        }
      }
      return;
    }

    if (method === 'studio.overview') {
      const rawCid = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
      if (rawCid && !UUID_RE.test(rawCid)) {
        client.sendJson({ type: 'res', reqId, ok: false, error: 'invalid_cascade_id' });
        return;
      }
      try {
        const result = await udsClient.request(
          'studio.overview',
          rawCid ? { cascadeId: rawCid } : {},
          { timeoutMs: 8500 }
        );
        if (!client.closed) client.sendJson({ type: 'res', reqId, ok: true, result });
      } catch (err) {
        if (!client.closed) {
          client.sendJson({ type: 'res', reqId, ok: false, error: err?.code || err?.message || 'uds_error' });
        }
      }
      return;
    }

    if (method === 'models.list') {
      const rawCid = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
      if (rawCid && !UUID_RE.test(rawCid)) {
        client.sendJson({ type: 'res', reqId, ok: false, error: 'invalid_cascade_id' });
        return;
      }
      try {
        const result = await udsClient.request(
          'models.list',
          rawCid ? { cascadeId: rawCid } : {},
          { timeoutMs: 6500 }
        );
        if (!client.closed) client.sendJson({ type: 'res', reqId, ok: true, result });
      } catch (err) {
        if (!client.closed) {
          client.sendJson({ type: 'res', reqId, ok: false, error: err?.code || err?.message || 'uds_error' });
        }
      }
      return;
    }

    if (method === 'convo.watch') {
      const cascadeId = typeof params.cascadeId === 'string' ? params.cascadeId.trim() : '';
      if (!UUID_RE.test(cascadeId) || typeof params.watch !== 'boolean') {
        client.sendJson({ type: 'res', reqId, ok: false, error: 'invalid_watch_params' });
        return;
      }

      if (params.watch) {
        if (client.closed || client.socketDestroyed()) return;
        try {
          const result = await udsClient.request('convo.watch', { cascadeId, watch: true });
          // Guard disconnect during async UDS request to prevent orphaned watch on daemon
          if (client.closed || client.socketDestroyed()) {
            if ((watchRefCounts.get(cascadeId) || 0) === 0) {
              udsClient.request('convo.watch', { cascadeId, watch: false }).catch(() => {});
            }
            return;
          }
          if (!client.watchedCids.has(cascadeId)) {
            client.watchedCids.add(cascadeId);
            watchRefCounts.set(cascadeId, (watchRefCounts.get(cascadeId) || 0) + 1);
          }
          client.sendJson({ type: 'res', reqId, ok: true, result });
        } catch (err) {
          if (!client.closed) {
            client.sendJson({ type: 'res', reqId, ok: false, error: err?.code || err?.message || 'uds_error' });
          }
        }
      } else {
        const hadWatch = client.watchedCids.delete(cascadeId);
        let shouldForwardUnwatch = false;
        if (hadWatch) {
          const nextCount = (watchRefCounts.get(cascadeId) || 1) - 1;
          if (nextCount <= 0) {
            watchRefCounts.delete(cascadeId);
            shouldForwardUnwatch = true;
          } else {
            watchRefCounts.set(cascadeId, nextCount);
          }
        } else if (!watchRefCounts.has(cascadeId)) {
          shouldForwardUnwatch = true;
        }

        if (shouldForwardUnwatch) {
          try {
            const result = await udsClient.request('convo.watch', { cascadeId, watch: false });
            if (!client.closed) client.sendJson({ type: 'res', reqId, ok: true, result });
          } catch (err) {
            if (!client.closed) {
              client.sendJson({ type: 'res', reqId, ok: false, error: err?.code || err?.message || 'uds_error' });
            }
          }
        } else {
          client.sendJson({
            type: 'res',
            reqId,
            ok: true,
            result: { ok: true, watching: false, activeStreams: watchRefCounts.size },
          });
        }
      }
    }
  }

  function attachWsConnection(socket, head, clientKey, { deflateEnabled = false } = {}) {
    socket.setNoDelay?.(true);
    socket.setKeepAlive?.(true, 15_000);

    let rxBuf = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
    let fragChunks = null;
    let fragBytes = 0;
    let fragCompressed = false;
    let closeSent = false;

    const client = {
      closed: false,
      cleanedUp: false,
      authenticated: false,
      bufferingWelcome: false,
      welcomeBuffer: [],
      lastRxAt: now(),
      awaitingPong: false,
      missedPongs: 0,
      activeWriteDispatches: 0,
      activeReadDispatches: 0,
      deflateEnabled: Boolean(deflateEnabled),
      device: null,
      clientKey,
      companionCapable: false,
      watchedCids: new Set(),
      watcherConvoSigs: new Map(),
      socketDestroyed: () => socket.destroyed,
      markAlive() {
        client.lastRxAt = now();
        client.awaitingPong = false;
        client.missedPongs = 0;
      },
      sendJson(obj) {
        if (client.closed || socket.destroyed || !socket.writable) return;
        if (socket.writableLength > maxWriteBufferBytes) {
          audit?.append('ws_backpressure_disconnect', {
            deviceId: client.device?.deviceId,
            clientKey,
            writableLength: socket.writableLength,
          });
          client.close(4002, 'backpressure_limit_exceeded');
          return;
        }
        try {
          const rawBuf = Buffer.from(JSON.stringify(obj), 'utf8');
          if (client.deflateEnabled && rawBuf.length >= WS_DEFLATE_MIN_BYTES) {
            const compressed = deflateWsPayload(rawBuf);
            if (compressed) {
              socket.write(encodeWsFrame(0x1, compressed, true));
              return;
            }
          }
          socket.write(encodeWsFrame(0x1, rawBuf));
        } catch {}
      },
      sendServerPing() {
        if (client.closed || socket.destroyed || !socket.writable) return;
        if (client.watcherOnly) {
          client.watcherPingTicks = (client.watcherPingTicks || 0) + 1;
          if (client.watcherPingTicks % 3 !== 0) return;
        }
        if (client.awaitingPong) {
          client.missedPongs += 1;
          if (client.missedPongs >= 3) {
            audit?.append('ws_ping_timeout', { deviceId: client.device?.deviceId, clientKey });
            client.close(4002, 'ping_timeout');
            return;
          }
        }
        client.awaitingPong = true;
        if (client.authenticated && !client.watcherOnly) {
          client.sendJson({ type: 'ping', ts: now() });
        }
        try {
          socket.write(encodeWsFrame(0x9, Buffer.from('maga-hb', 'utf8')));
        } catch {}
      },
      close(code = 1000, reason = '') {
        if (client.closed) return;
        client.closed = true;
        if (!closeSent && !socket.destroyed && socket.writable) {
          closeSent = true;
          try {
            socket.write(encodeWsFrame(0x8, encodeClosePayload(code, reason)));
          } catch {}
        }
        cleanupClient();
        try {
          socket.destroy();
        } catch {}
      },
    };

    allConnections.add(client);

    const helloTimer = setTimeout(() => {
      if (!client.authenticated && !client.closed) {
        client.sendJson({ type: 'error', error: 'hello_timeout' });
        client.close(4008, 'hello_timeout');
      }
    }, helloTimeoutMs);
    helloTimer.unref?.();

    function cleanupClient() {
      if (client.cleanedUp) return;
      client.cleanedUp = true;
      clearTimeout(helloTimer);
      client.bufferingWelcome = false;
      client.welcomeBuffer = [];
      allConnections.delete(client);
      if (client.authenticated) {
        authenticatedClients.delete(client);
        releaseClientWatches(client);
        scheduleTapDeactivateIfIdle();
      }
      if (companionBridge && client.companionCapable) {
        companionBridge.handleClientDisconnect(client);
      }
    }

    function sendPong(payload) {
      if (client.closed || socket.destroyed || !socket.writable) return;
      try {
        socket.write(encodeWsFrame(0xA, payload.subarray(0, 125)));
      } catch {}
    }

    async function onTextFrame(utf8Text) {
      let parsed;
      try {
        parsed = JSON.parse(utf8Text);
      } catch {
        if (!client.authenticated) {
          client.sendJson({ type: 'error', error: 'invalid_hello_json' });
          client.close(1002, 'invalid_json');
        } else {
          client.sendJson({ type: 'error', error: 'invalid_json' });
        }
        return;
      }

      if (!client.authenticated) {
        clearTimeout(helloTimer);
        const res = auth.verifyHello(parsed, { clientKey });
        if (!res.ok) {
          client.sendJson({ type: 'error', error: res.error, retryAfterSec: res.retryAfterSec });
          const closeCode =
            res.error === 'device_revoked' || res.error === 'unknown_device'
              ? 4001
              : res.error === 'rate_limited'
                ? 4029
                : 1008;
          client.close(closeCode, res.error);
          return;
        }
        client.authenticated = true;
        client.device = res.device;
        client.watcherOnly = Boolean(res.watcherOnly);
        client.companionCapable =
          Array.isArray(parsed.capabilities) && parsed.capabilities.includes('companion_rpc');
        await sendInitialSync(client, { lastSeq: res.lastSeq, lastEpoch: res.lastEpoch });
        return;
      }

      await handleAuthenticatedMessage(client, parsed);
    }

    let processing = Promise.resolve();
    function enqueueTextFrame(text) {
      client.markAlive();
      if (client.authenticated) {
        let parsed = null;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          if (parsed.type === 'ping') {
            client.sendJson({
              type: 'pong',
              ts: typeof parsed.ts === 'number' && Number.isFinite(parsed.ts) ? parsed.ts : now(),
            });
            return;
          }
          if (parsed.type === 'pong') {
            return;
          }
          if (parsed.type === 'req' && WRITE_METHODS.has(String(parsed.method || '').trim())) {
            const maxClientWriteDispatches = Math.max(8, maxConcurrentWrites * 2);
            if (client.activeWriteDispatches >= maxClientWriteDispatches) {
              if (parsed.reqId !== undefined && parsed.reqId !== null) {
                client.sendJson({ type: 'res', reqId: parsed.reqId, ok: false, error: 'too_many_concurrent_writes' });
              }
              return;
            }
            client.activeWriteDispatches += 1;
            handleAuthenticatedMessage(client, parsed)
              .catch(() => {})
              .finally(() => {
                client.activeWriteDispatches = Math.max(0, client.activeWriteDispatches - 1);
              });
            return;
          }
          const reqMethod = parsed.type === 'req' ? String(parsed.method || '').trim() : '';
          if (reqMethod && READ_METHODS.has(reqMethod) && reqMethod !== 'convo.watch') {
            if (client.activeReadDispatches >= DEFAULT_MAX_CONCURRENT_READS) {
              if (parsed.reqId !== undefined && parsed.reqId !== null) {
                client.sendJson({ type: 'res', reqId: parsed.reqId, ok: false, error: 'too_many_concurrent_reads' });
              }
              return;
            }
            client.activeReadDispatches += 1;
            handleAuthenticatedMessage(client, parsed)
              .catch(() => {})
              .finally(() => {
                client.activeReadDispatches = Math.max(0, client.activeReadDispatches - 1);
              });
            return;
          }
        }
      }
      processing = processing.then(() => onTextFrame(text)).catch(() => {});
    }

    function consumeFrames() {
      const effectiveMaxFrameBytes = client.authenticated
        ? maxFrameBytes
        : Math.min(maxFrameBytes, PRE_AUTH_MAX_FRAME_BYTES);
      while (rxBuf.length >= 2 && !client.closed) {
        const b0 = rxBuf[0];
        const b1 = rxBuf[1];
        const fin = (b0 & 0x80) !== 0;
        const rsv = b0 & 0x70;
        const rsv1 = (b0 & 0x40) !== 0;
        const rsv23 = b0 & 0x30;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        const isControl = (opcode & 0x08) !== 0;
        const validRsv = rsv23 === 0 && (!rsv1 || (client.deflateEnabled && !isControl && opcode === 0x1));

        if (!validRsv || !masked) {
          client.close(1002, 'protocol_error');
          return;
        }

        let offset = 2;
        let payloadLen = b1 & 0x7f;
        if (payloadLen === 126) {
          if (rxBuf.length < offset + 2) return;
          payloadLen = rxBuf.readUInt16BE(offset);
          offset += 2;
        } else if (payloadLen === 127) {
          if (rxBuf.length < offset + 8) return;
          const bigLen = rxBuf.readBigUInt64BE(offset);
          if (bigLen > BigInt(effectiveMaxFrameBytes)) {
            client.close(1009, 'frame_too_large');
            return;
          }
          payloadLen = Number(bigLen);
          offset += 8;
        }

        if (payloadLen > effectiveMaxFrameBytes) {
          client.close(1009, 'frame_too_large');
          return;
        }

        const totalFrameLen = offset + 4 + payloadLen;
        if (rxBuf.length < totalFrameLen) return;

        const maskKey = rxBuf.subarray(offset, offset + 4);
        const rawPayload = rxBuf.subarray(offset + 4, totalFrameLen);
        rxBuf = rxBuf.subarray(totalFrameLen);

        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i += 1) {
          unmasked[i] = rawPayload[i] ^ maskKey[i & 3];
        }

        if (isControl) {
          if (!fin || payloadLen > 125) {
            client.close(1002, 'invalid_control_frame');
            return;
          }
          if (opcode === 0x8) {
            client.close(1000, 'normal_closure');
            return;
          }
          if (opcode === 0x9) {
            sendPong(unmasked);
          } else if (opcode === 0xA) {
            client.markAlive();
          }
          continue;
        }

        if (opcode === 0x2) {
          client.close(1003, 'binary_unsupported');
          return;
        }

        if (opcode === 0x1) {
          if (fragChunks !== null) {
            client.close(1002, 'unexpected_text_during_fragment');
            return;
          }
          if (fin) {
            if (rsv1) {
              try {
                const inflated = inflateWsPayload(unmasked, effectiveMaxFrameBytes);
                enqueueTextFrame(inflated.toString('utf8'));
              } catch (err) {
                client.close(err?.code === 'ERR_BUFFER_TOO_LARGE' ? 1009 : 1002, 'invalid_compressed_frame');
                return;
              }
            } else {
              enqueueTextFrame(unmasked.toString('utf8'));
            }
          } else {
            fragChunks = [unmasked];
            fragBytes = unmasked.length;
            fragCompressed = rsv1;
          }
          continue;
        }

        if (opcode === 0x0) {
          if (fragChunks === null) {
            client.close(1002, 'unexpected_continuation');
            return;
          }
          fragBytes += unmasked.length;
          if (fragBytes > effectiveMaxFrameBytes) {
            fragChunks = null;
            fragCompressed = false;
            client.close(1009, 'message_too_large');
            return;
          }
          fragChunks.push(unmasked);
          if (fin) {
            const fullBuf = Buffer.concat(fragChunks, fragBytes);
            const wasCompressed = fragCompressed;
            fragChunks = null;
            fragBytes = 0;
            fragCompressed = false;
            if (wasCompressed) {
              try {
                const inflated = inflateWsPayload(fullBuf, effectiveMaxFrameBytes);
                enqueueTextFrame(inflated.toString('utf8'));
              } catch (err) {
                client.close(err?.code === 'ERR_BUFFER_TOO_LARGE' ? 1009 : 1002, 'invalid_compressed_frame');
                return;
              }
            } else {
              enqueueTextFrame(fullBuf.toString('utf8'));
            }
          }
          continue;
        }

        client.close(1002, 'unknown_opcode');
        return;
      }
    }

    socket.on('data', (chunk) => {
      if (client.closed) return;
      rxBuf = rxBuf.length > 0 ? Buffer.concat([rxBuf, chunk]) : chunk;
      consumeFrames();
    });

    socket.once('end', () => {
      client.closed = true;
      cleanupClient();
      try {
        socket.destroy();
      } catch {}
    });

    socket.once('close', () => {
      client.closed = true;
      cleanupClient();
    });

    socket.once('error', () => {
      client.closed = true;
      cleanupClient();
    });

    if (rxBuf.length > 0) {
      consumeFrames();
    }
  }

  async function handleUpgrade(req, socket, head) {
    if (closed) {
      writeHttpRejection(socket, 503, 'gateway_shutting_down');
      return;
    }

    const method = String(req?.method || '').toUpperCase();
    const upgradeHdr = String(req?.headers?.upgrade || '').toLowerCase();
    const connHdr = String(req?.headers?.connection || '').toLowerCase();
    const wsVersion = String(req?.headers?.['sec-websocket-version'] || '').trim();
    const wsKey = String(req?.headers?.['sec-websocket-key'] || '').trim();

    if (
      method !== 'GET' ||
      upgradeHdr !== 'websocket' ||
      !connHdr.split(',').some((t) => t.trim() === 'upgrade') ||
      wsVersion !== '13' ||
      !wsKey
    ) {
      writeHttpRejection(socket, 400, 'invalid_websocket_upgrade');
      return;
    }

    let keyBytes = 0;
    try {
      keyBytes = Buffer.from(wsKey, 'base64').length;
    } catch {
      keyBytes = 0;
    }
    if (keyBytes !== 16) {
      writeHttpRejection(socket, 400, 'invalid_websocket_key');
      return;
    }

    const check = await transportGuard.verifyUpgrade(req, { activePort: getActivePort() });
    if (!check.ok) {
      audit?.append('ws_upgrade_rejected', {
        error: check.error,
        remoteAddr: req?.socket?.remoteAddress,
      });
      writeHttpRejection(socket, check.status || 403, check.error);
      return;
    }

    const clientKey = transportGuard.getClientKey(req, check.edge);
    const acceptKey = crypto.createHash('sha1').update(`${wsKey}${WS_GUID}`, 'utf8').digest('base64');
    const deflateEnabled = clientOffersPerMessageDeflate(req);

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey}\r\n` +
        (deflateEnabled
          ? 'Sec-WebSocket-Extensions: permessage-deflate; server_no_context_takeover; client_no_context_takeover\r\n'
          : '') +
        '\r\n'
    );

    attachWsConnection(socket, head, clientKey, { deflateEnabled });
  }

  function close() {
    if (closed) return;
    closed = true;
    clearTapDeactivateTimer();
    if (pingTimer) clearInterval(pingTimer);
    if (revocationTimer) clearInterval(revocationTimer);
    try {
      dirWatcher?.close();
    } catch {}
    unsubTap();
    unsubConnect();
    for (const cid of watchRefCounts.keys()) {
      udsClient?.request('convo.watch', { cascadeId: cid, watch: false }).catch(() => {});
    }
    watchRefCounts.clear();
    if (tapActive) {
      tapActive = false;
      udsClient?.request('tap.setActive', { active: false }).catch(() => {});
    }
    for (const client of Array.from(allConnections)) {
      client.close(1001, 'gateway_shutdown');
    }
    allConnections.clear();
    authenticatedClients.clear();
  }

  return {
    epoch,
    handleUpgrade,
    kickRevokedClients,
    close,
    getCompanionClients: () =>
      Array.from(authenticatedClients).filter((c) => c.companionCapable && !c.closed),
    getStats: () => ({
      epoch,
      seq,
      ringSize: ring.length,
      connectedClients: authenticatedClients.size,
      totalConnections: allConnections.size,
      watchedCount: watchRefCounts.size,
      tapActive,
    }),
  };
}
