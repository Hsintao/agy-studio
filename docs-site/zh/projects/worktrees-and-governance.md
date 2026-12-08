# Worktree 隔离、项目护栏与文件锁

## 对话级 Git Worktree 隔离

打开会话顶栏的工作树菜单，即可创建、切换、核验或合入关联的 Worktree。每场对话都可绑定到独立工作目录。也可以使用全局 `maga-git-workflow/bin/wt.mjs`，或在 AGY Studio 仓库内运行 `npm run wt:new -- <type>/<slug>`。

## Git 工作流策略

在 **设置 → Git 工作流** 中设置仓库策略。清除仓库的覆盖配置后即可恢复默认策略。

| 模式 | 行为 |
| --- | --- |
| `observe` | 允许在当前工作目录进行日常编辑，仍会检查不可逆操作和敏感信息。 |
| `protect-main` | 将改动引导到受保护分支以外。 |
| `worktree-only` | 将改动限制在关联的工作树内，保持主工作目录稳定。 |

项目门控可配置审查是否继承全局设置、由谁执行命令锁，以及远程进程清理按共享主机还是专用主机处理。策略保存在 `~/.gemini/antigravity/anti-claude/` 下的 Studio 用户目录中。

## 文件与参数锁

在仓库根目录的 `.agents/locks.json` 中声明要保护的文件或命令参数。`maga-anchors` 在本机检查文件编辑和终端命令，命中规则时要求确认。

## Projects 全局中心

在 **Projects** 查看活跃会话、后台任务和关联的工作树。打开项目详情可检查改动、编辑项目说明，或使用 **经验提炼（Distill）** 汇总近期会话的经验。

![Projects 中心多仓库概览](/images/zh/projects-hub-v2.png)
