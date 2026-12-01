# 长期维护与故障排查

AGY Studio 按“低维护、跨大版本可自保”设计，当 Google Antigravity Desktop 自动升级时可快速定位并保持工作不中断。

## 1. 宿主漂移自动只读安全模式（Host-Drift Safe-Mode）

当本机 Antigravity Desktop 版本高于已验证基线（`VERIFIED_HOST_BASELINES.latestVerifiedVersion`，当前为 **`2.36.0`** / 已在 **`2.36.x`** 实机验证）时，后台服务会自动执行一次只读契约探测（`studio/daemon/host-tripwire.mjs`）：

- 校验关键 DOM（`read_dom_testid`）、React Fiber（`read_fiber_store`）与 SQLite（`sqlite_schema`）契约。
- 需**连续两次探测失败**才会触发（避免冷启动慢导致误判），且在离线状态下保持被动。
- 一旦确认关键契约破坏，系统自动进入**只读安全模式**：停用界面注入、暂停后台 `/compact` 派发，写操作 RPC 返回 `safe_mode_active`，确保官方客户端照常可用、绝不拖垮工作流。

随时查看或手动解除安全模式：

```bash
node studio/cli.mjs safe-mode status
node studio/cli.mjs safe-mode off
```

---

## 2. 一行命令暂停与恢复（`studio:off` / `studio:on`）

无需卸载即可临时回到纯原版界面，所有个人偏好、用量历史与项目治理快照完整保留：

```bash
# 暂停界面注入与后台 Auto-Compact（约 2.5 秒内生效）
npm run studio:off
# 或：node studio/cli.mjs off

# 随时一键恢复
npm run studio:on
# 或：node studio/cli.mjs on
```

---

## 3. 宿主升级后的三步排查清单

如果某次 Antigravity 更新引起界面异常或触发了安全模式：

1. **只读探测宿主契约**：
   ```bash
   npm run probe:host
   ```
   查看 `hostVersion`、`summary.criticalFailures` 与 `results[]` 中报出的具体契约 ID 及对应 `modulePaths`。
2. **运行完整健康诊断**：
   ```bash
   npm run doctor
   ```
   核对 `paused`、`safeMode`、`hostBaseline`、`daemonAlignedWithDeploy`、`cdpStatus` 与 `studioBundle.jsInjected`。
3. **升级适配或快速回退**：
   - 在设置抽屉检查新版本一键升级，或重新运行稳定版安装脚本。
   - 如需仅撤销 Studio 注入块（保留基础守护）：
     ```bash
     npm run rollback
     ```

---

## 4. 同类扩展兼容性矩阵

| 扩展 / 工具 | 共存状态 | 说明 |
| :--- | :--- | :--- |
| **`INK-Q/agy-fast`** | 可共存 | 与 AGY Studio 互不冲突 |
| **`Lumidarin/agy-capsule`** | 已内置（勿重复启用） | 已按 MIT 协议整合至 `vendor/agy-capsule/`，请关闭独立版避免冲突 |
| **`oil-oil/agy-fast-io`** | 已内置可选插件 | 通过 `--with-rules` / `-WithRules` 启用 `maga-fast-io`，升级时自动迁移旧版 `~/.gemini/AGENTS.md` 区块 |
| **`WhiteBr1ck/agy-powertools`** | 避免同时启用 | 与 AGY Studio 运行时 DOM 挂载存在重叠 |

---

## 5. 网络代理排查（`Error Loading Models` / `EOF`）

出现 `Error Loading Models` 或 `EOF` 报错通常源自 Antigravity 原生后端连接 Google 服务时的代理或 TLS 中断：

1. 在代理客户端中开启 **系统代理** 或 **TUN 模式**。
2. 运行诊断检查代理环境变量透传情况：
   ```bash
   node studio/cli.mjs doctor
   ```
3. 查看输出中的 `proxyDiagnostics` 提示（macOS `LaunchAgent` 会透传终端代理变量，Windows 会直接报告系统/环境变量代理差异）。

---

## 6. 进阶扩展

<details>
<summary>自托管远程控制（面向自备域名或私有组网环境的高级用户）</summary>

AGY Studio 内置一套**默认关闭**的本地回环网关（严格仅监听 `127.0.0.1:18791`），配套桌面/移动端响应式 PWA 与 Android 客户端，支持在外查看对话、审批工具、查看 Git Diff，以及只读查看全局决策收件箱与交付回执。

- **写操作红线**：分支合入（`Merge` / `Squash`）与 Worktree Fork & Race **严格限定桌面端**，绝不向远程网关开放。
- **边界认证红线**：必须自行配置 **Cloudflare Access** 或 **Tailscale 私有组网**进行边界认证，**严禁通过无认证内网穿透直接将 `127.0.0.1:18791` 暴露到公网**。
- 命令行管理入口：
  ```bash
  node studio/cli.mjs remote status
  node studio/cli.mjs remote on
  node studio/cli.mjs remote pair
  node studio/cli.mjs remote devices
  node studio/cli.mjs remote revoke <device-id>
  node studio/cli.mjs remote off
  ```

</details>
