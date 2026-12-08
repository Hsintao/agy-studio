/**
 * Pure-DOM Views for AGY Studio Settings -> Remote Control L2 View & L1 Summary.
 */
import { fragmentWithDoc, h } from '../../shared/dom-kit.mjs';
import { renderQrSvgEl } from './qr-svg.mjs';
import {
  renderDescRow,
  renderField,
  renderNote,
  renderRowText,
  renderSection,
  renderSegBtn,
  renderSegGroup,
  renderSwitchRow,
  renderTools,
} from './ui-primitives.mjs';

function isLoopbackHost(host) {
  const hStr = String(host || '').trim().toLowerCase();
  return hStr === '127.0.0.1' || hStr === 'localhost' || hStr === '::1' || hStr === '[::1]';
}

export function extractEditablePublicUrl(cfg) {
  if (!cfg || typeof cfg !== 'object') return '';
  for (const orig of cfg.allowedOrigins || []) {
    try {
      const u = new URL(String(orig || '').trim());
      if (u.protocol === 'https:' && !isLoopbackHost(u.hostname)) return u.origin;
    } catch {}
  }
  for (const host of cfg.allowedHosts || []) {
    const clean = String(host || '').trim().toLowerCase();
    if (clean && !isLoopbackHost(clean) && !clean.startsWith('127.0.0.1:') && !clean.startsWith('localhost:')) {
      return `https://${clean}`;
    }
  }
  return '';
}

export function getRemoteL1Summary(state, L) {
  const st = state?.remoteStatus;
  if (!st || !st.config) return L('远程网关 ·配对与通道', 'Gateway · QR & Tunnel');
  const cfg = st.config;
  const gw = st.gateway || {};
  if (!cfg.enabled) return L('已关闭', 'Off');
  const port = gw.port || cfg.port || 18791;
  const runLbl = gw.running ? L(`运行中 :${port}`, `Running :${port}`) : L('等待守护', 'Starting');
  const devCnt = Number(st.activeDeviceCount || 0);
  return `${runLbl}${devCnt > 0 ? ` · ${L(`${devCnt} 台设备`, `${devCnt} dev`)}` : ''}`;
}

function formatTsShort(ts) {
  const n = Number(ts || 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  try {
    return new Date(n).toLocaleString([], {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function remoteBtn(action, label, extraAttrs = {}, doc) {
  return h(
    'button',
    { ...extraAttrs, doc, type: 'button', className: 'agy-ms-btn', 'data-ms-remote-action': action },
    label
  );
}

export function renderL2Remote(state, { L, doc } = {}) {
  const st = state?.remoteStatus;
  const cfg = st?.config || {
    enabled: false,
    port: 18791,
    transport: 'loopback',
    allowedHosts: ['127.0.0.1', 'localhost'],
    allowedOrigins: [],
    cfAccessTeamDomain: '',
    cfAccessAud: '',
    tailscaleAllowedUsers: [],
    allowLocalPairingWithoutEdge: true,
  };
  const draft = state?.remoteDraft || {};
  const transport = draft.transport || cfg.transport || 'loopback';
  const port = draft.port ?? (cfg.port || 18791);
  const publicUrl = draft.publicUrl ?? (transport === 'trusted-proxy' ? cfg.proxyOrigin || '' : extractEditablePublicUrl(cfg));
  const cfTeam = draft.cfAccessTeamDomain !== undefined ? draft.cfAccessTeamDomain : (cfg.cfAccessTeamDomain || '');
  const cfAud = draft.cfAccessAud !== undefined ? draft.cfAccessAud : String(cfg.cfAccessAud || '');
  const tsUsers =
    draft.tailscaleUsers !== undefined
      ? draft.tailscaleUsers
      : (Array.isArray(cfg.tailscaleAllowedUsers) ? cfg.tailscaleAllowedUsers.join(', ') : '');
  const localPairOn =
    draft.allowLocalPairingWithoutEdge !== undefined
      ? Boolean(draft.allowLocalPairingWithoutEdge)
      : cfg.allowLocalPairingWithoutEdge !== false;
  const androidIncludeUaTag =
    draft.androidIncludeUaTag !== undefined
      ? Boolean(draft.androidIncludeUaTag)
      : Boolean(cfg.androidIncludeUaTag);
  const androidUaTag =
    draft.androidUaTag !== undefined
      ? String(draft.androidUaTag || '')
      : String(cfg.androidUaTag || '');

  const gw = st?.gateway || {};
  let pillTone = 'muted';
  let pillText = L('未启用', 'Disabled');
  if (cfg.enabled) {
    if (gw.running && gw.healthStatus === 'edge_auth_required') {
      pillTone = 'ok';
      pillText = L(`运行中 :${gw.port || port} · 外网鉴权中`, `Running :${gw.port || port} · Edge Auth`);
    } else if (gw.running && gw.healthStatus === 'ok') {
      pillTone = 'ok';
      pillText = L(`运行中 :${gw.port || port}`, `Running :${gw.port || port}`);
    } else if (gw.running) {
      pillTone = 'warn';
      pillText = L(`网关异常 (${gw.healthStatus || 'checking'})`, `Unhealthy (${gw.healthStatus || 'checking'})`);
    } else {
      pillTone = 'warn';
      pillText = L('已启用 · 等待守护启动', 'Enabled · Waiting');
    }
  }

  const fpShort = st?.gatewayFingerprint ? st.gatewayFingerprint.slice(0, 12) : L('未生成', 'None');
  const diag = state?.remoteDiagnostics || st?.diagnostics || null;
  const diagItems = Array.isArray(diag?.items) ? diag.items.filter((x) => x && x.level !== 'info') : [];
  const diagEl = diagItems.length
    ? h(
        'div',
        { className: 'agy-ms-remote-diag-list', doc },
        diagItems.map((it) =>
          h(
            'div',
            { className: 'agy-ms-remote-diag-item', 'data-level': it.level || 'warn', doc },
            it.message || it.code
          )
        )
      )
    : state?.remoteDiagnostics
      ? h(
          'div',
          { className: 'agy-ms-remote-diag-list', doc },
          h(
            'div',
            { className: 'agy-ms-remote-diag-item', doc },
            L('✓ 网关配置、权限与构建产物检查全部通过。', '✓ All gateway config, permission & build checks passed.')
          )
        )
      : null;

  const tunnelTarget = `http://127.0.0.1:${port}`;
  let transportFields = [];
  if (transport === 'cloudflare-access') {
    const tun = st?.tunnel && typeof st.tunnel === 'object' ? st.tunnel : null;
    let tunnelStatusEl = null;
    if (tun) {
      const connLabel = tun.ready
        ? L(`Tunnel 就绪 (${tun.readyConnections ?? '?'} 连接)`, `Tunnel ready (${tun.readyConnections ?? '?'} conn)`)
        : tun.reachable
          ? L('Tunnel 未就绪 (0 连接)', 'Tunnel unready (0 conn)')
          : L('cloudflared 指标端口不可达', 'cloudflared metrics unreachable');
      const proto = tun.service?.protocol || tun.protocol;
      const protoPart = proto ? ` · ${L('协议', 'protocol')}: ${proto}` : '';
      const restartTime = tun.lastRestartAt ? formatTsShort(tun.lastRestartAt) : '';
      const restartPart = tun.lastRestartAt
        ? ` · ${L('最近重启', 'Last restart')}: ${restartTime || String(tun.lastRestartAt)}${tun.lastRestartReason ? ` (${tun.lastRestartReason})` : ''}`
        : '';
      tunnelStatusEl = h(
        'div',
        { className: 'agy-ms-row-desc', 'data-ms-remote-tunnel-status': '', doc },
        `${connLabel}${protoPart}${restartPart}`
      );
    }
    transportFields = [
      renderField(
        L('公网访问域名 URL（HTTPS）', 'Public HTTPS URL'),
        L('填入绑定在 Cloudflare Tunnel 上的自有域名，用于扫码链接与 Origin 白名单校验', 'Your custom Cloudflare Tunnel domain used in QR pairing URLs & Origin validation'),
        h('input', {
          doc,
          type: 'url',
          className: 'agy-ms-input',
          'data-ms-remote-input': 'publicUrl',
          value: String(publicUrl),
          spellcheck: 'false',
          placeholder: 'https://agy.yourdomain.com',
        }),
        doc
      ),
      renderField(
        L('Cloudflare Access Team Domain', 'Cloudflare Access Team Domain'),
        '',
        h('input', {
          doc,
          type: 'text',
          className: 'agy-ms-input',
          'data-ms-remote-input': 'cfAccessTeamDomain',
          value: String(cfTeam),
          spellcheck: 'false',
          placeholder: 'myteam.cloudflareaccess.com',
        }),
        doc
      ),
      renderField(
        L('Application AUD Tag', 'Application AUD Tag'),
        '',
        h('input', {
          doc,
          type: 'text',
          className: 'agy-ms-input',
          'data-ms-remote-input': 'cfAccessAud',
          value: String(cfAud),
          spellcheck: 'false',
          placeholder: '64-char Zero Trust AUD tag',
        }),
        doc
      ),
      h(
        'div',
        { className: 'agy-ms-field', doc },
        h(
          'div',
          { className: 'agy-ms-remote-tunnel-hint', doc },
          h('span', { doc }, `${L('cloudflared 本地源站地址', 'cloudflared origin')}: `, h('code', { doc }, tunnelTarget)),
          remoteBtn('copy-tunnel-target', L('复制', 'Copy'), {}, doc)
        ),
        tunnelStatusEl
      ),
    ];
  } else if (transport === 'trusted-proxy') {
    const detectedLanIps = Array.isArray(st?.detectedLanIps) ? st.detectedLanIps : [];
    const primaryLanIp = detectedLanIps[0] || '';
    const savedListen = String(cfg.proxyListenIp || '127.0.0.1').trim();
    const savedPeer = String(cfg.proxyPeerIp || '127.0.0.1').trim();
    const defaultProxyLoc = !isLoopbackHost(savedListen) || !isLoopbackHost(savedPeer) ? 'lan' : 'local';
    const proxyLoc = draft.proxyLocation === 'lan' ? 'lan' : draft.proxyLocation === 'local' ? 'local' : defaultProxyLoc;
    const listenVal = draft.proxyListenIp !== undefined ? draft.proxyListenIp : (proxyLoc === 'lan' && !isLoopbackHost(savedListen) ? savedListen : '');
    const peerVal = draft.proxyPeerIp !== undefined ? draft.proxyPeerIp : (proxyLoc === 'lan' && !isLoopbackHost(savedPeer) ? savedPeer : '');
    const previewTargetIp = proxyLoc === 'local' ? '127.0.0.1' : (listenVal || primaryLanIp || '127.0.0.1');
    const formattedPreviewIp = previewTargetIp.includes(':') && !previewTargetIp.startsWith('[') ? `[${previewTargetIp}]` : previewTargetIp;
    const proxyBackendPreview = `http://${formattedPreviewIp}:${port}`;
    const proxyLocBtns = [
      ['local', L('就在本机（推荐，免填 IP）', 'This computer (no IPs)')],
      ['lan', L('局域网其他设备（NAS / 软路由）', 'LAN device (NAS / Router)')],
    ].map(([val, lbl]) =>
      renderSegBtn({ role: 'radio', 'data-ms-remote-proxy-loc': val }, lbl, proxyLoc === val, doc)
    );

    transportFields = [
      renderField(
        L('公网 HTTPS 地址（手机访问的网址）', 'Public HTTPS URL'),
        L('填入你的域名；如果公网不是默认 443 端口，需带上端口号，例如 https://agy.example.com:8443', 'Domain your phone opens (include port if non-443, e.g. https://agy.example.com:8443)'),
        h('input', {
          doc,
          type: 'url',
          className: 'agy-ms-input',
          'data-ms-remote-input': 'publicUrl',
          value: String(publicUrl),
          placeholder: 'https://agy.example.com:8443',
        }),
        doc
      ),
      h(
        'div',
        { className: 'agy-ms-row is-stack', doc },
        renderRowText(
          L('反向代理部署在哪里？', 'Where does your reverse proxy run?'),
          L('Nginx / Lucky / Caddy 装在这台电脑上选「就在本机」（免填 IP）；装在 NAS 或软路由上再选右侧', 'Pick "This computer" if Nginx/Caddy/Lucky runs locally (no IPs needed); pick "LAN device" for a NAS or router'),
          doc
        ),
        renderSegGroup(L('反向代理部署位置', 'Reverse Proxy Location'), proxyLocBtns, true, 'radiogroup', doc)
      ),
      ...(proxyLoc === 'lan'
        ? [
            renderField(
              L('反代设备的局域网 IP（如 NAS / 软路由 IP）', 'Reverse proxy LAN IP (e.g. NAS / router)'),
              L('只允许这台反代设备连接本机网关，防止局域网内其他设备越权访问', 'Only this proxy IP can reach your gateway; blocks other LAN hosts'),
              h('input', {
                doc,
                className: 'agy-ms-input',
                'data-ms-remote-input': 'proxyPeerIp',
                value: String(peerVal),
                placeholder: L('填入运行 Lucky / Nginx 的设备内网 IP', 'LAN IP running Lucky / Nginx'),
              }),
              doc
            ),
            renderField(
              L('本机局域网 IP（留空自动填当前电脑 IP）', 'This computer LAN IP (leave blank to auto-detect)'),
              primaryLanIp
                ? L(`已检测到当前电脑内网 IP：${primaryLanIp}，留空保存将自动使用该地址`, `Detected this computer's LAN IP: ${primaryLanIp}. Leave blank to use it automatically`)
                : L('让局域网内的反代能连到这台电脑；留空将自动检测本机内网 IP', 'Allows the LAN proxy to reach this computer; leave blank to auto-detect'),
              h('input', {
                doc,
                className: 'agy-ms-input',
                'data-ms-remote-input': 'proxyListenIp',
                value: String(listenVal),
                placeholder: primaryLanIp ? L(`留空自动使用 ${primaryLanIp}`, `Auto: ${primaryLanIp}`) : L('留空自动检测本机内网 IP', 'Auto-detect LAN IP'),
              }),
              doc
            ),
          ]
        : []),
      h(
        'div',
        { className: 'agy-ms-field', doc },
        h(
          'div',
          { className: 'agy-ms-remote-tunnel-hint', doc },
          h('span', { doc }, `${L('反代转发目标地址', 'Proxy backend target')}: `, h('code', { doc }, proxyBackendPreview)),
          remoteBtn('copy-proxy-target', L('复制', 'Copy'), { 'data-ms-copy-val': proxyBackendPreview }, doc)
        )
      ),
      renderField(
        L('反代校验密钥（请求头 X-AGY-Proxy-Token）', 'Proxy auth token (header X-AGY-Proxy-Token)'),
        L('点下方生成后粘贴到反代的自定义请求头中；同时开启 WebSocket、保留 Host 并设置 X-Forwarded-Proto: https', 'Paste into your proxy custom headers; also enable WebSocket, preserve Host, and set X-Forwarded-Proto: https'),
        [
          h('input', {
            doc,
            type: 'password',
            autocomplete: 'new-password',
            className: 'agy-ms-input',
            'data-ms-remote-input': 'proxyToken',
            placeholder: cfg.proxyTokenConfigured
              ? L('已保存，留空沿用', 'Saved; leave blank to reuse')
              : L('先点下方按钮生成密钥，再粘贴到反代请求头', 'Generate a key below and paste it into the proxy header'),
          }),
          remoteBtn('generate-proxy-token', L('生成并复制代理密钥', 'Generate and copy proxy key'), {}, doc),
        ],
        doc
      ),
    ];
  } else if (transport === 'tailscale-serve') {
    transportFields = [
      renderField(
        L('Tailscale HTTPS 地址（可选）', 'Tailscale HTTPS URL (Optional)'),
        '',
        h('input', {
          doc,
          type: 'url',
          className: 'agy-ms-input',
          'data-ms-remote-input': 'publicUrl',
          value: String(publicUrl),
          spellcheck: 'false',
          placeholder: 'https://mac.tailnet-xxxx.ts.net',
        }),
        doc
      ),
      renderField(
        L('允许的 Tailscale 用户邮箱（逗号分隔）', 'Allowed Tailscale Users (comma-separated)'),
        '',
        h('input', {
          doc,
          type: 'text',
          className: 'agy-ms-input',
          'data-ms-remote-input': 'tailscaleUsers',
          value: String(tsUsers),
          spellcheck: 'false',
          placeholder: 'alice@example.com',
        }),
        doc
      ),
    ];
  } else {
    transportFields = [
      renderSwitchRow(
        'allowLocalPairingWithoutEdge',
        'remote-local-pair',
        L('允许本机 Loopback 直接配对', 'Allow Local Loopback Pairing'),
        L('仅在通过本机浏览器或 SSH 隧道访问 http://127.0.0.1 时使用', 'For localhost browser or SSH local port-forwarding sessions'),
        localPairOn,
        doc
      ),
      h(
        'div',
        { className: 'agy-ms-field', doc },
        h(
          'div',
          { className: 'agy-ms-remote-tunnel-hint', doc },
          h('span', { doc }, `${L('本机调试地址', 'Local URL')}: `, h('code', { doc }, tunnelTarget)),
          remoteBtn('copy-tunnel-target', L('复制', 'Copy'), {}, doc)
        )
      ),
    ];
  }

  const pairRole = state?.remotePairRole || 'observe';
  const pairTtl = Number(state?.remotePairTtl || 120);
  const pairing = state?.remotePairing;
  let qrStageEl = null;
  if (pairing && pairing.code && pairing.pairingUrl) {
    const isExpired = Number(pairing.expiresAt || 0) > 0 && Date.now() > Number(pairing.expiresAt);
    if (isExpired) {
      qrStageEl = h(
        'div',
        { className: 'agy-ms-remote-qr-stage', doc },
        h('div', { className: 'agy-ms-remote-diag-item', 'data-level': 'warn', doc }, L('配对二维码已过期，请点击上方按钮重新生成。', 'Pairing QR expired — generate a new code.')),
        renderTools(remoteBtn('clear-pair', L('收起', 'Hide'), {}, doc), { style: { padding: '2px 0 0', justifyContent: 'center' } }, doc)
      );
    } else {
      let qrSvgEl = null;
      try {
        qrSvgEl = renderQrSvgEl(pairing.pairingUrl, { sizePx: 180, quietZone: 4, doc });
      } catch {
        qrSvgEl = null;
      }
      const expStr = formatTsShort(pairing.expiresAt);
      qrStageEl = h(
        'div',
        { className: 'agy-ms-remote-qr-stage', doc },
        qrSvgEl ? h('div', { className: 'agy-ms-remote-qr-box', doc }, qrSvgEl) : null,
        h('div', { className: 'agy-ms-remote-qr-code', doc }, pairing.code),
        h('div', { className: 'agy-ms-remote-qr-url', doc }, pairing.pairingUrl),
        h(
          'div',
          { className: 'agy-ms-row-desc', style: { margin: '0' }, doc },
          L(
            `角色：${pairing.role === 'steer' ? '受控写 (steer)' : '只读观察 (observe)'} · 过期：${expStr}`,
            `Role: ${pairing.role} · Expires: ${expStr}`
          )
        ),
        renderTools(
          [
            remoteBtn('copy-pair-url', L('复制链接', 'Copy URL'), {}, doc),
            remoteBtn('copy-pair-code', L('复制配对码', 'Copy Code'), {}, doc),
            remoteBtn('clear-pair', L('收起', 'Hide'), {}, doc),
          ],
          { style: { padding: '2px 0 0', justifyContent: 'center' } },
          doc
        )
      );
    }
  }

  const activeDevices = Array.isArray(st?.devices) ? st.devices.filter((d) => !d?.revokedAt) : [];
  const revokedCount = Number(st?.revokedDeviceCount || 0);
  const deviceNodes = activeDevices.length
    ? activeDevices.map((d) => {
        const isSteer = d.role === 'steer' || d.role === 'admin';
        const nextRole = isSteer ? 'observe' : 'steer';
        const lastSeenStr = d.lastSeenAt ? formatTsShort(d.lastSeenAt) : L('未连接', 'Never');
        return h(
          'div',
          { className: 'agy-ms-remote-dev-row', doc },
          h(
            'div',
            { className: 'agy-ms-row-text', doc },
            h('div', { className: 'agy-ms-row-title', doc }, d.name),
            h(
              'div',
              { className: 'agy-ms-remote-dev-meta', doc },
              h('span', { className: 'agy-ms-remote-role-badge', doc }, isSteer ? L('受控写 · steer', 'steer') : L('只读 · observe', 'observe')),
              h('span', { doc }, L(`最近活跃 ${lastSeenStr}`, `Last seen ${lastSeenStr}`))
            )
          ),
          h(
            'div',
            { className: 'agy-ms-remote-dev-actions', doc },
            h(
              'button',
              {
                doc,
                type: 'button',
                className: 'agy-ms-btn',
                'data-ms-remote-device-id': d.deviceId,
                'data-ms-remote-device-role': nextRole,
              },
              isSteer ? L('降为只读', 'To Observe') : L('升为协作', 'To Steer')
            ),
            h(
              'button',
              {
                doc,
                type: 'button',
                className: 'agy-ms-btn is-danger',
                'data-ms-remote-revoke': d.deviceId,
              },
              L('吊销', 'Revoke')
            )
          )
        );
      })
    : [
        renderDescRow(
          L('暂无已配对设备；点击上方生成二维码即可通过手机 Safari/Chrome 配对。', 'No paired devices yet. Generate a QR code above to pair from your phone.'),
          doc
        ),
      ];

  const gwCard = h(
    'div',
    { className: 'agy-ms-card', doc },
    h(
      'div',
      { className: 'agy-ms-remote-hdr', doc },
      renderRowText(
        L('启用远程控制网关', 'Enable Remote Gateway'),
        L('设备配对后使用签名验证，连接方式由下方访问通道决定', 'Uses device signatures and the selected access transport'),
        doc
      ),
      h(
        'button',
        {
          doc,
          type: 'button',
          className: 'agy-ms-switch',
          role: 'switch',
          'data-ms-remote-toggle': 'enabled',
          'aria-label': L('启用远程控制网关', 'Enable Remote Gateway'),
          'aria-checked': cfg.enabled ? 'true' : 'false',
        },
        h('span', { doc })
      )
    ),
    h(
      'div',
      { className: 'agy-ms-remote-meta', doc },
      h(
        'span',
        { className: 'agy-ms-remote-pill', 'data-tone': pillTone, doc },
        h('span', { className: 'agy-ms-remote-dot', doc }),
        h('span', { doc }, pillText)
      ),
      h('span', { doc }, `${L('宿主窗口', 'Hosts')}: ${Number(st?.hostCount || 0)}`),
      h('span', { doc }, `${L('指纹', 'FP')}: ${fpShort}`)
    ),
    renderTools(
      [remoteBtn('refresh', L('刷新状态', 'Refresh'), {}, doc), remoteBtn('diagnose', L('运行诊断', 'Diagnostics'), {}, doc)],
      { style: { borderTop: '1px solid var(--ms-border)' } },
      doc
    ),
    diagEl
  );

  const transportBtns = [
    ['cloudflare-access', L('Cloudflare 域名', 'CF Access')],
    ['trusted-proxy', L('自有域名反代', 'Own reverse proxy')],
    ['loopback', L('仅本机', 'Loopback')],
    ['tailscale-serve', 'Tailscale'],
  ].map(([val, lbl]) => renderSegBtn({ role: 'radio', 'data-ms-remote-transport': val }, lbl, transport === val, doc));

  const transportSec = renderSection(
    L('外网通道与域配置', 'Transport & Custom Domain'),
    [
      h(
        'div',
        { className: 'agy-ms-row is-stack', doc },
        renderRowText(
          L('访问通道', 'Access Transport'),
          L('推荐使用自有域名 + Cloudflare Tunnel，不占用手机 VPN 槽位', 'Own domain + Cloudflare Tunnel works directly in mobile Safari without a VPN slot'),
          doc
        ),
        renderSegGroup(L('访问通道', 'Access Transport'), transportBtns, true, 'radiogroup', doc)
      ),
      renderField(
        L('本地服务端口（默认 18791）', 'Local Gateway Port (default 18791)'),
        L('AGY 远程网关在这台电脑上运行的端口，通常保持默认 18791 即可', 'Port where the AGY remote gateway runs on this computer (keep 18791 unless occupied)'),
        h('input', {
          doc,
          type: 'number',
          className: 'agy-ms-input',
          'data-ms-remote-input': 'port',
          min: '1024',
          max: '65535',
          value: String(port),
        }),
        doc
      ),
      ...transportFields,
      renderTools(
        remoteBtn('save-config', L('保存通道配置', 'Save Transport Config'), {}, doc),
        { style: { borderTop: '1px solid var(--ms-border)' } },
        doc
      ),
    ],
    '',
    doc
  );

  const androidSec = renderSection(
    L('Android APK 打包选项', 'Android APK Build Options'),
    [
      renderSwitchRow(
        'androidIncludeUaTag',
        'remote-android-ua',
        L('打包时附加自定义 User-Agent 标记', 'Embed Custom User-Agent Tag in APK'),
        L('默认不添加。仅当反代/WAF 按自定义 User-Agent 放行私有客户端时开启', 'Disabled by default. Enable only if your reverse proxy/WAF filters by a custom User-Agent tag'),
        androidIncludeUaTag,
        doc
      ),
      androidIncludeUaTag
        ? renderField(
            L('自定义 User-Agent 标记（8–96 位字母/数字/._/-）', 'Custom User-Agent Tag (8–96 chars: A-Z, 0-9, . _ / -)'),
            '',
            [
              h('input', {
                doc,
                type: 'text',
                className: 'agy-ms-input',
                'data-ms-remote-input': 'androidUaTag',
                value: androidUaTag,
                spellcheck: 'false',
                placeholder: 'AGYRemote/your-private-tag',
              }),
              renderTools(
                [
                  remoteBtn('generate-android-ua', L('生成随机 UA 标记', 'Generate Random Tag'), {}, doc),
                  remoteBtn('copy-android-ua', L('复制标记', 'Copy Tag'), {}, doc),
                  remoteBtn('save-android-build', L('保存打包配置', 'Save Build Config'), {}, doc),
                ],
                { style: { padding: '4px 0 0' } },
                doc
              ),
            ],
            doc
          )
        : null,
    ],
    '',
    doc
  );

  const pairRoleBtns = [
    ['observe', L('只读观察 (observe)', 'Observe Only')],
    ['steer', L('受控协作 (steer)', 'Steer (Controlled Write)')],
  ].map(([val, lbl]) => renderSegBtn({ role: 'radio', 'data-ms-remote-pair-role': val }, lbl, pairRole === val, doc));

  const pairTtlBtns = [
    [60, '60s'],
    [120, '2m'],
    [300, '5m'],
  ].map(([sec, lbl]) => renderSegBtn({ role: 'radio', 'data-ms-remote-pair-ttl': String(sec) }, lbl, pairTtl === sec, doc));

  const pairingSec = renderSection(
    L('扫码与一次性配对', 'QR Pairing (Single-Use)'),
    [
      h(
        'div',
        { className: 'agy-ms-row is-stack', doc },
        renderRowText(
          L('授予设备权限角色', 'Device Role'),
          L('只读仅看进度与用量；受控写可审批权限、发送消息、触发 /compact', 'Observe reads status & timeline; Steer can approve actions, send & compact'),
          doc
        ),
        renderSegGroup(L('配对角色', 'Pairing Role'), pairRoleBtns, true, 'radiogroup', doc)
      ),
      h(
        'div',
        { className: 'agy-ms-row', doc },
        renderRowText(L('配对码有效期', 'Code TTL'), '', doc),
        renderSegGroup(L('有效期', 'TTL'), pairTtlBtns, false, 'radiogroup', doc)
      ),
      renderTools(
        remoteBtn('pair', L('生成本地二维码与配对码', 'Generate QR & Code'), {}, doc),
        { style: { borderTop: '1px solid var(--ms-border)' } },
        doc
      ),
      qrStageEl,
    ],
    '',
    doc
  );

  const devicesSec = renderSection(
    L(`已配对设备（活跃 ${activeDevices.length}）`, `Paired Devices (${activeDevices.length} Active)`),
    [
      ...deviceNodes,
      revokedCount > 0
        ? renderDescRow(L(`另有 ${revokedCount} 台已吊销设备记录`, `${revokedCount} revoked device(s) archived`), doc)
        : null,
    ],
    '',
    doc
  );

  const noteEl = renderNote(
    L(
      '安全隔离：远程设备公钥、配对码与 Tunnel 配置仅保存在 ~/.gemini/antigravity/anti-claude/remote/（0600 权限），不会包含在「导出配置 JSON」中；点击吊销将立即切断设备 WebSocket 会话。',
      'Isolation: gateway identity, device keys and tunnel settings stay in ~/.gemini/antigravity/anti-claude/remote/ (0600) and are excluded from JSON exports. Revoking a device closes active WebSocket sessions immediately.'
    ),
    doc
  );

  return fragmentWithDoc(doc, gwCard, transportSec, androidSec, pairingSec, devicesSec, noteEl);
}
