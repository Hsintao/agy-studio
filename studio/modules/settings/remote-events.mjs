/**
 * Delegated Events & RPC Helpers for AGY Studio Settings -> Remote Control View.
 */

const REMOTE_ERR_MESSAGES = {
  invalid_proxy_origin: ['请填写完整的 HTTPS 域名和外网端口，例如 https://agy.example.com:8443', 'Enter an HTTPS domain and external port'],
  invalid_proxy_ip: ['监听与代理来源必须是具体的内网或回环 IP', 'Enter a specific private or loopback address for both IPs'],
  invalid_proxy_token: ['请生成代理密钥，或使用 32–128 位字母、数字、下划线、短横线', 'Generate a key or enter 32–128 URL-safe characters'],
  missing_cf_access_config: ['请先填写 Cloudflare Team Domain 与 AUD', 'Enter Cloudflare Team Domain & AUD first'],
  missing_tailscale_allowlist: ['请至少填写一个允许的 Tailscale 邮箱', 'Enter at least one allowed Tailscale user'],
  invalid_public_url: ['公网访问地址格式无效', 'Invalid public HTTPS URL'],
  public_url_must_be_https: ['外网地址必须使用 HTTPS', 'Public URL must use HTTPS'],
  invalid_port: ['端口需为 1024–65535 整数', 'Port must be between 1024 and 65535'],
  wildcard_forbidden: ['安全策略禁止通配符 * 或 0.0.0.0', 'Wildcard * or 0.0.0.0 is forbidden'],
  invalid_android_ua_tag: ['自定义 UA 标记需为 8–96 位字母、数字、._/-', 'UA tag must be 8–96 chars (A-Z, 0-9, . _ / -)'],
  missing_android_ua_tag: ['请先填写或生成自定义 UA 标记，再保存', 'Enter or generate a custom UA tag before saving'],
};

function readRemoteDraftFromRoot(root, state) {
  const cur = state?.remoteStatus?.config || {};
  const draft = Object.assign({}, state?.remoteDraft || {});
  const transport = draft.transport || cur.transport || 'loopback';
  const portRaw = root.querySelector('[data-ms-remote-input="port"]')?.value?.trim();
  const port = portRaw ? Number(portRaw) : Number(draft.port ?? (cur.port || 18791));
  const publicUrlEl = root.querySelector('[data-ms-remote-input="publicUrl"]');
  const cfTeamEl = root.querySelector('[data-ms-remote-input="cfAccessTeamDomain"]');
  const cfAudEl = root.querySelector('[data-ms-remote-input="cfAccessAud"]');
  const tsUsersEl = root.querySelector('[data-ms-remote-input="tailscaleUsers"]');
  const androidUaEl = root.querySelector('[data-ms-remote-input="androidUaTag"]');

  const proxyLoc =
    draft.proxyLocation === 'lan' || draft.proxyLocation === 'local'
      ? draft.proxyLocation
      : cur.proxyListenIp && cur.proxyListenIp !== '127.0.0.1' && cur.proxyListenIp !== '::1'
        ? 'lan'
        : cur.proxyPeerIp && cur.proxyPeerIp !== '127.0.0.1' && cur.proxyPeerIp !== '::1'
          ? 'lan'
          : 'local';

  return {
    transport,
    port,
    ...(transport === 'trusted-proxy' ? {
      proxyLocation: proxyLoc,
      ...(proxyLoc === 'lan' ? {
        proxyListenIp: root.querySelector('[data-ms-remote-input="proxyListenIp"]')?.value.trim() ?? '',
        proxyPeerIp: root.querySelector('[data-ms-remote-input="proxyPeerIp"]')?.value.trim() ?? '',
      } : {
        proxyListenIp: '127.0.0.1',
        proxyPeerIp: '127.0.0.1',
      }),
      proxyToken: root.querySelector('[data-ms-remote-input="proxyToken"]')?.value.trim() || '',
    } : {}),
    ...(publicUrlEl ? { publicUrl: publicUrlEl.value.trim() } : draft.publicUrl !== undefined ? { publicUrl: draft.publicUrl } : {}),
    ...(cfTeamEl ? { cfAccessTeamDomain: cfTeamEl.value.trim() } : draft.cfAccessTeamDomain !== undefined ? { cfAccessTeamDomain: draft.cfAccessTeamDomain } : {}),
    ...(cfAudEl ? { cfAccessAud: cfAudEl.value.trim() } : draft.cfAccessAud !== undefined ? { cfAccessAud: draft.cfAccessAud } : {}),
    ...(tsUsersEl ? { tailscaleAllowedUsers: tsUsersEl.value.trim() } : draft.tailscaleUsers !== undefined ? { tailscaleAllowedUsers: draft.tailscaleUsers } : {}),
    ...(draft.allowLocalPairingWithoutEdge !== undefined ? { allowLocalPairingWithoutEdge: draft.allowLocalPairingWithoutEdge } : {}),
    ...(draft.androidIncludeUaTag !== undefined ? { androidIncludeUaTag: Boolean(draft.androidIncludeUaTag) } : {}),
    ...(androidUaEl ? { androidUaTag: androidUaEl.value.trim() } : draft.androidUaTag !== undefined ? { androidUaTag: draft.androidUaTag } : {}),
  };
}

function captureDraftFields(root, state) {
  const cur = state?.remoteDraft || {};
  const next = { ...cur };
  const portEl = root.querySelector('[data-ms-remote-input="port"]');
  const pubEl = root.querySelector('[data-ms-remote-input="publicUrl"]');
  const cfTeamEl = root.querySelector('[data-ms-remote-input="cfAccessTeamDomain"]');
  const cfAudEl = root.querySelector('[data-ms-remote-input="cfAccessAud"]');
  const tsUsersEl = root.querySelector('[data-ms-remote-input="tailscaleUsers"]');
  const androidUaEl = root.querySelector('[data-ms-remote-input="androidUaTag"]');
  for (const key of ['proxyListenIp', 'proxyPeerIp']) {
    const el = root.querySelector(`[data-ms-remote-input="${key}"]`);
    if (el) next[key] = el.value.trim();
  }
  if (portEl && portEl.value.trim()) next.port = Number(portEl.value.trim());
  if (pubEl) next.publicUrl = pubEl.value.trim();
  if (cfTeamEl) next.cfAccessTeamDomain = cfTeamEl.value.trim();
  if (cfAudEl) next.cfAccessAud = cfAudEl.value.trim();
  if (tsUsersEl) next.tailscaleUsers = tsUsersEl.value.trim();
  if (androidUaEl) next.androidUaTag = androidUaEl.value.trim();
  state.remoteDraft = next;
}

async function copyText(text) {
  if (!text) return false;
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(String(text));
      return true;
    }
  } catch {}
  return false;
}

function toastError(flashToast, code, fallbackZh, fallbackEn) {
  const pair = REMOTE_ERR_MESSAGES[code];
  if (pair) flashToast(pair[0], pair[1], 'error');
  else flashToast(fallbackZh, fallbackEn, 'error');
}

export function loadRemoteControlStatusIfNeeded(state, viewName, onLoaded) {
  if (!state || (viewName !== 'l1' && viewName !== 'remote')) return;
  if (state.remoteStatus || state.remoteLoading) return;
  if (typeof window?.__agProjectCall !== 'function') return;
  state.remoteLoading = true;
  Promise.resolve(window.__agProjectCall('getRemoteControlStatus', {}, 5000))
    .then((res) => {
      state.remoteLoading = false;
      if (res && res.ok) {
        state.remoteStatus = res;
        onLoaded?.();
      }
    })
    .catch(() => {
      state.remoteLoading = false;
    });
}

export async function handleRemoteSettingsClick(target, root, { state, renderActiveHost, flashToast }) {
  const callRpc = window?.__agProjectCall;

  const toggleBtn = target.closest('[data-ms-remote-toggle="enabled"]');
  if (toggleBtn && typeof callRpc === 'function') {
    const nextEnabled = toggleBtn.getAttribute('aria-checked') !== 'true';
    const formPayload = readRemoteDraftFromRoot(root, state);
    const res = await callRpc('saveRemoteControlConfig', { ...formPayload, enabled: nextEnabled }, 6000).catch(() => null);
    if (res?.ok) {
      state.remoteStatus = res;
      state.remotePairing = null;
      state.remoteDraft = null;
      renderActiveHost(true);
      flashToast(nextEnabled ? '✓ 远程网关已启用' : '✓ 远程网关已关闭', nextEnabled ? '✓ Remote enabled' : '✓ Remote disabled');
    } else {
      toastError(flashToast, res?.error, '切换网关状态失败', 'Failed to toggle gateway');
    }
    return true;
  }

  const localPairBtn = target.closest('[data-ms-kind="remote-local-pair"][data-ms-key="allowLocalPairingWithoutEdge"]');
  if (localPairBtn && typeof callRpc === 'function') {
    const nextVal = localPairBtn.getAttribute('aria-checked') !== 'true';
    const formPayload = readRemoteDraftFromRoot(root, state);
    const res = await callRpc('saveRemoteControlConfig', { ...formPayload, allowLocalPairingWithoutEdge: nextVal }, 5000).catch(() => null);
    if (res?.ok) {
      state.remoteStatus = res;
      if (state.remoteDraft) state.remoteDraft.allowLocalPairingWithoutEdge = nextVal;
      renderActiveHost(true);
      flashToast('✓ 已保存', '✓ Saved');
    } else {
      toastError(flashToast, res?.error, '保存失败', 'Save failed');
    }
    return true;
  }

  const androidUaToggleBtn = target.closest('[data-ms-kind="remote-android-ua"][data-ms-key="androidIncludeUaTag"]');
  if (androidUaToggleBtn && typeof callRpc === 'function') {
    captureDraftFields(root, state);
    const nextVal = androidUaToggleBtn.getAttribute('aria-checked') !== 'true';
    const curTag = String(state.remoteDraft?.androidUaTag ?? state.remoteStatus?.config?.androidUaTag ?? '').trim();
    if (!nextVal) {
      const formPayload = readRemoteDraftFromRoot(root, state);
      const res = await callRpc('saveRemoteControlConfig', { ...formPayload, androidIncludeUaTag: false }, 5000).catch(() => null);
      if (res?.ok) {
        state.remoteStatus = res;
        state.remoteDraft = Object.assign({}, state.remoteDraft || {}, { androidIncludeUaTag: false });
        renderActiveHost(true);
        flashToast('✓ 已关闭打包自定义 UA 标记', '✓ APK custom UA tag disabled');
      } else {
        toastError(flashToast, res?.error, '保存失败', 'Save failed');
      }
      return true;
    }
    state.remoteDraft = Object.assign({}, state.remoteDraft || {}, {
      androidIncludeUaTag: true,
      ...(curTag ? { androidUaTag: curTag } : {}),
    });
    if (curTag) {
      const formPayload = readRemoteDraftFromRoot(root, state);
      const res = await callRpc('saveRemoteControlConfig', { ...formPayload, androidIncludeUaTag: true, androidUaTag: curTag }, 5000).catch(() => null);
      if (res?.ok) {
        state.remoteStatus = res;
        renderActiveHost(true);
        flashToast('✓ 已开启打包自定义 UA 标记', '✓ APK custom UA tag enabled');
        return true;
      }
    }
    renderActiveHost(true);
    return true;
  }

  const proxyLocBtn = target.closest('[data-ms-remote-proxy-loc]');
  if (proxyLocBtn) {
    captureDraftFields(root, state);
    const nextLoc = proxyLocBtn.getAttribute('data-ms-remote-proxy-loc') === 'lan' ? 'lan' : 'local';
    state.remoteDraft = Object.assign({}, state.remoteDraft || {}, {
      proxyLocation: nextLoc,
      ...(nextLoc === 'local' ? { proxyListenIp: '127.0.0.1', proxyPeerIp: '127.0.0.1' } : {}),
    });
    renderActiveHost(true);
    return true;
  }

  const transportBtn = target.closest('[data-ms-remote-transport]');
  if (transportBtn) {
    captureDraftFields(root, state);
    state.remoteDraft = Object.assign({}, state.remoteDraft || {}, {
      transport: transportBtn.getAttribute('data-ms-remote-transport') || 'loopback',
    });
    renderActiveHost(true);
    return true;
  }

  const pairRoleBtn = target.closest('[data-ms-remote-pair-role]');
  if (pairRoleBtn) {
    state.remotePairRole = pairRoleBtn.getAttribute('data-ms-remote-pair-role') || 'observe';
    renderActiveHost(true);
    return true;
  }

  const pairTtlBtn = target.closest('[data-ms-remote-pair-ttl]');
  if (pairTtlBtn) {
    const n = Number(pairTtlBtn.getAttribute('data-ms-remote-pair-ttl') || 120);
    if (Number.isInteger(n)) state.remotePairTtl = n;
    renderActiveHost(true);
    return true;
  }

  const roleSwitchBtn = target.closest('[data-ms-remote-device-id][data-ms-remote-device-role]');
  if (roleSwitchBtn && typeof callRpc === 'function') {
    const deviceId = roleSwitchBtn.getAttribute('data-ms-remote-device-id') || '';
    const role = roleSwitchBtn.getAttribute('data-ms-remote-device-role') || 'observe';
    const res = await callRpc('updateRemoteDeviceRole', { deviceId, role }, 5000).catch(() => null);
    if (res?.ok) {
      state.remoteStatus = res;
      renderActiveHost(true);
      flashToast('✓ 设备角色已更新', '✓ Device role updated');
    } else {
      flashToast('更新角色失败', 'Role update failed', 'error');
    }
    return true;
  }

  const revokeBtn = target.closest('[data-ms-remote-revoke]');
  if (revokeBtn && typeof callRpc === 'function') {
    const deviceId = revokeBtn.getAttribute('data-ms-remote-revoke') || '';
    const res = await callRpc('revokeRemoteDevice', { deviceId }, 5000).catch(() => null);
    if (res?.ok) {
      state.remoteStatus = res;
      renderActiveHost(true);
      flashToast('✓ 设备已吊销并下线', '✓ Device revoked');
    } else {
      flashToast('吊销失败', 'Revoke failed', 'error');
    }
    return true;
  }

  const remActBtn = target.closest('[data-ms-remote-action]');
  if (!remActBtn) return false;
  const act = remActBtn.getAttribute('data-ms-remote-action');

  if (act === 'generate-android-ua') {
    const tag = `AGYRemote/${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
    const uaInput = root.querySelector('[data-ms-remote-input="androidUaTag"]');
    if (uaInput) uaInput.value = tag;
    state.remoteDraft = Object.assign({}, state.remoteDraft || {}, { androidIncludeUaTag: true, androidUaTag: tag });
    if (await copyText(tag)) {
      flashToast('✓ 已生成并复制 UA 标记，点击「保存打包配置」生效', '✓ UA tag generated & copied; click Save to apply');
    } else {
      flashToast('✓ 已生成 UA 标记，点击「保存打包配置」生效', '✓ UA tag generated; click Save to apply');
    }
  } else if (act === 'copy-android-ua') {
    const val = root.querySelector('[data-ms-remote-input="androidUaTag"]')?.value?.trim() || state.remoteStatus?.config?.androidUaTag || '';
    if (val && (await copyText(val))) flashToast('✓ 已复制自定义 UA 标记', '✓ Custom UA tag copied');
  } else if (act === 'save-android-build' && typeof callRpc === 'function') {
    captureDraftFields(root, state);
    const formPayload = readRemoteDraftFromRoot(root, state);
    const res = await callRpc('saveRemoteControlConfig', formPayload, 6000).catch(() => null);
    if (res?.ok) {
      state.remoteStatus = res;
      state.remoteDraft = null;
      renderActiveHost(true);
      flashToast('✓ Android 打包配置已保存', '✓ Android build config saved');
    } else {
      toastError(flashToast, res?.error, '保存打包配置失败', 'Failed to save build config');
    }
  } else if (act === 'generate-proxy-token') {
    const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
    if (await copyText(token)) {
      root.querySelector('[data-ms-remote-input="proxyToken"]').value = token;
      flashToast('已复制。粘贴到反代请求头，再保存通道配置', 'Copied. Paste into the proxy header, then save the transport.');
    } else {
      flashToast('剪贴板不可用，请手动填入代理密钥', 'Clipboard unavailable; enter a proxy key manually.', 'error');
    }
  } else if (act === 'refresh' && typeof callRpc === 'function') {
    const res = await callRpc('getRemoteControlStatus', {}, 5000).catch(() => null);
    if (res?.ok) {
      state.remoteStatus = res;
      renderActiveHost(true);
      flashToast('✓ 状态已刷新', '✓ Status refreshed');
    } else {
      flashToast('刷新失败', 'Refresh failed', 'error');
    }
  } else if (act === 'diagnose' && typeof callRpc === 'function') {
    const res = await callRpc('runRemoteDiagnostics', {}, 6000).catch(() => null);
    if (res && typeof res.ok === 'boolean') {
      state.remoteDiagnostics = res;
      renderActiveHost(true);
      flashToast(res.ok ? '✓ 诊断通过' : '发现配置/环境警告', res.ok ? '✓ Diagnostics passed' : 'Issues detected', res.ok ? 'ok' : 'error');
    } else {
      flashToast('运行诊断失败', 'Diagnostics failed', 'error');
    }
  } else if (act === 'save-config' && typeof callRpc === 'function') {
    const formPayload = readRemoteDraftFromRoot(root, state);
    const res = await callRpc('saveRemoteControlConfig', formPayload, 6000).catch(() => null);
    if (res?.ok) {
      state.remoteStatus = res;
      state.remotePairing = null;
      state.remoteDraft = null;
      state.remoteDiagnostics = null;
      renderActiveHost(true);
      flashToast('✓ 通道配置已保存', '✓ Transport saved');
    } else {
      toastError(flashToast, res?.error, '保存通道配置失败', 'Save failed');
    }
  } else if (act === 'pair' && typeof callRpc === 'function') {
    const role = state.remotePairRole || 'observe';
    const ttlSec = Number(state.remotePairTtl || 120);
    const res = await callRpc('createRemotePairing', { role, ttlSec }, 5000).catch(() => null);
    if (res?.ok) {
      state.remotePairing = res;
      renderActiveHost(true);
      flashToast('✓ 配对二维码已生成', '✓ Pairing QR ready');
    } else {
      flashToast('生成配对码失败', 'Failed to generate code', 'error');
    }
  } else if (act === 'copy-pair-url') {
    if (await copyText(state.remotePairing?.pairingUrl)) flashToast('✓ 已复制配对链接', '✓ Pairing URL copied');
  } else if (act === 'copy-pair-code') {
    if (await copyText(state.remotePairing?.code)) flashToast('✓ 已复制配对码', '✓ Code copied');
  } else if (act === 'copy-proxy-target') {
    const val = remActBtn.getAttribute('data-ms-copy-val') || '';
    if (val && (await copyText(val))) flashToast('✓ 已复制反代转发目标地址', '✓ Proxy backend target copied');
  } else if (act === 'copy-tunnel-target') {
    const portVal = root.querySelector('[data-ms-remote-input="port"]')?.value?.trim() || state.remoteStatus?.config?.port || 18791;
    if (await copyText(`http://127.0.0.1:${portVal}`)) flashToast('✓ 已复制本地源站地址', '✓ Tunnel origin copied');
  } else if (act === 'clear-pair') {
    state.remotePairing = null;
    renderActiveHost(true);
  }
  return true;
}
