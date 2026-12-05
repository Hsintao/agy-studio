# Worktree 隔离、自适应规则、文件锁与专机集群模式

核心守护进程仓库需要严防误提交 `main`，而一次性实验脚本或个人文档目录则不该整天弹确认框。AGY Studio 按项目类型匹配对应护栏，并且把规则保存在本地用户目录，不写脏业务仓库。

## 对话级 Git Worktree 隔离

会话顶部常驻的项目与分支栏（`#agy-conv-project-bar`）可以把每场对话物理绑定到独立 Worktree：

- 点开顶栏 `#agy-wt-menu` 即可创建、切换 Worktree，或查看当前 Worktree 的测试回执、碰撞雷达与合入状态；也支持通过全局 `wt.mjs` 或 `npm run wt:new -- <type>/<slug>` 操作。
- 对于尚未初始化的空白文件夹，Cockpit 治理条支持一键 `git init -b main` 或通过 `/grill-me` 交互式定制规则。

---

## 纯文件系统项目识别与历史试跑（Replay Check）

`maga-git-workflow` 通过纯文件系统探针（带 `$HOME/.git` 边界天花板，避免 `git` 子进程超时误判）识别 `app / infra / exploration / prototype / docs` 5 类目录形态与操作风险特征，推荐 `observe`、`protect-main` 或 `worktree-only` 规则：

- **本地存储**：所有策略与快照均存放在 `~/.gemini/antigravity/anti-claude/`，不向业务代码库注入配置文件。
- **离线历史试跑（Replay Check）**：调严规则前，可在项目驾驶舱或 `gov.mjs replay` 拿本机近期真实操作日志离线重放一遍，预览会新增哪些拦截或放行。
- **10 份策略快照回滚**：每次变更自动备份，支持 1 键撤销回退至前序状态。

---

## `.agents/locks.json` 确定性文件与参数锁

在仓库根目录编写 `.agents/locks.json`，即可零 LLM 成本锁定关键配置文件或训练超参。`maga-anchors` 在 `PreToolUse` 阶段解析文件编辑与本地/远程命令（含 heredoc 与 `ssh` 脚本体），命中即弹出强确认（`force_ask`）。

---

## 单租户训练集群专机模式（`remoteKill: dedicated`）

在独享 GPU/NPU 训练机上，默认防误杀规则可能打断实验进程清理。在 **AGY Studio Settings**（或 `gov.mjs`）中将对应项目的 `gates.remoteKill` 设为 `dedicated`：

- **直接放行**：常规训练/推理进程清理（如 `pkill -f swift/cli/sft.py`、`fuser -k /dev/davinci*`、`kill "$PID"`、`torchrun` 指定实验）以及只读 `kill -0` 探活。
- **仍旧严守红线**：`rm -rf` 危险路径、`scancel` / `kubectl delete` 整批作业删除、系统守护进程与广播 `kill -9 -1` 依旧会被拦截确认。

---

## Projects 全局中心

全局 Projects 墙汇总了各仓库的活跃/待办/运行状态徽章、工作树数量、30 天用量热力条与在线 `AGENTS.md` 编辑器；进入项目详情页可直接把未提交改动或近期 Commit Diff 作为 `@` 上下文插入提问，或点击 **经验提炼（Distill）** 收敛跨会话规范。

![Projects 中心多仓库概览](/images/zh/projects-hub-v2.png)
