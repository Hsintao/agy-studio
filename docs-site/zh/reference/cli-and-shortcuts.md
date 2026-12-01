# CLI 命令与快捷键速查

汇总 AGY Studio 日常运维命令、通用 Worktree 工具、自适应治理 CLI 与全局决策收件箱键盘快捷键。

## Studio 管理命令（`studio/cli.mjs`）

在 AGY Studio 安装目录（macOS `~/.local/share/agy-studio` 或 `~/Developer/agy-studio`；Windows `$env:LOCALAPPDATA\agy-studio`）下运行：

| 命令行 | `npm` 快捷脚本 | 作用 |
| :--- | :--- | :--- |
| `node studio/cli.mjs plan` | — | 零写入预览全部受管路径与未改动宿主文件清单 |
| `node studio/cli.mjs install` | `npm run install-all` | 构建用户产物、安装守护进程、部署 Studio 并同步受管插件 |
| `node studio/cli.mjs deploy` | `npm run deploy` | 重新构建并热部署运行时 JS/CSS 产物 |
| `node studio/cli.mjs doctor` | `npm run doctor` | 检查守护状态、CDP 挂载、插件同步、宿主基线与网络代理诊断 |
| `node studio/cli.mjs off` | `npm run studio:off` | 不卸载即暂停界面注入与后台 Auto-Compact |
| `node studio/cli.mjs on` | `npm run studio:on` | 恢复界面注入 |
| `node studio/cli.mjs safe-mode [status\|off\|on]` | — | 查看或切换宿主漂移只读安全模式 |
| `node studio/cli.mjs rollback` | `npm run rollback` | 移除 Studio 注入块与受管插件并还原默认态 |
| `node studio/probe-host.mjs` | `npm run probe:host` | 只读探测 Antigravity DOM / React Fiber / SQLite 契约 |
| `node studio/smoke-live.mjs` | `npm run smoke:live` | 对运行中的 Antigravity 执行实机挂载冒烟校验 |

---

## 通用 Git Worktree 工具（`wt.mjs`）

可在**任意**本地 Git 仓库直接使用，无需仓内配置脚本：

```bash
WT="$HOME/.gemini/config/plugins/maga-git-workflow/bin/wt.mjs"

# 列出当前仓库全部 Worktree 与分支状态
node "$WT" list --repo "<仓库目录>"

# 创建兄弟 Worktree 及新分支（例如 feat/auth-fix）
node "$WT" new feat/auth-fix --repo "<仓库目录>" [--base main]

# 清理已合入的 Worktree（可选同时删除分支）
node "$WT" clean feat/auth-fix --repo "<仓库目录>" [--delete-branch]

# 只读查看当前仓库生效的本地治理策略
node "$WT" policy --repo "<仓库目录>"
```

在 AGY Studio 本仓库内亦可使用快捷命令 `npm run wt:list`、`npm run wt:new -- <type>/<slug>` 与 `npm run wt:clean -- <branch-or-path>`。

---

## 自适应项目治理 CLI（`gov.mjs`）

对任意项目进行形态探测、本机历史试跑预览、变更预览、应用与快照回滚（`~/.gemini/config/plugins/maga-git-workflow/bin/gov.mjs`）：

```bash
GOV="$HOME/.gemini/config/plugins/maga-git-workflow/bin/gov.mjs"

# 探测项目形态（app|infra|exploration|prototype|docs）与风险特征
node "$GOV" probe --dir "<目标目录>" [--intent "<项目简述>"] --json

# 用本机历史日志离线试跑预览候选策略影响（只读、零上传、零 CoT）
node "$GOV" replay --dir "<目标目录>" --mode protect-main --json

# 零写入预览策略变更 Diff 与围栏式 AGENTS.md 建议片段
node "$GOV" plan --dir "<目标目录>" --mode protect-main --archetype app --json

# 原子应用策略（自动存回滚快照；Agent 调用时会自动暂停等待用户确认）
node "$GOV" apply --dir "<目标目录>" --mode protect-main --archetype app --reason "团队协作仓库" --json

# 从最近 10 份策略快照中一键撤销上次变更
node "$GOV" rollback --dir "<目标目录>" --json

# 查看或修改全局个人协作偏好
node "$GOV" persona --show --json
```

---

## 全局决策收件箱快捷键

| 按键（macOS / Windows） | 操作 |
| :--- | :--- |
| <kbd>⌘J</kbd> / <kbd>Ctrl+J</kbd> | 任意界面呼出或关闭全局决策与合入收件箱（兼容中文输入法） |
| <kbd>j</kbd> / <kbd>↓</kbd> | 向下选中下一条 |
| <kbd>k</kbd> / <kbd>↑</kbd> | 向上选中上一条 |
| <kbd>Enter</kbd> 或 <kbd>a</kbd> | Jump-and-Act：跳转至对应对话/子代理并挂载原生审批卡（合入确认态下执行合入） |
| <kbd>r</kbd> | 打开选中 Worktree 的完整**交付回执抽屉** |
| <kbd>m</kbd> | 展开内联**无头安全合入**冲突预检与确认面板 |
| <kbd>⌘Enter</kbd> / <kbd>Ctrl+Enter</kbd> | 在提交说明输入框内直接确认安全合入 |
| <kbd>d</kbd> | 忽略选中告警或条目 |
| <kbd>Esc</kbd> | 退出内联合入确认，或关闭收件箱弹窗 |
