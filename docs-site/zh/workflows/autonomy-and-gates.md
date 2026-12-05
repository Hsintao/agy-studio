# 自治档位、趁热压缩与跨模型审查门禁

主输入框旁的单一自治胶囊（`#agy-autonomy-pill`）统一管理三套无人值守保障机制，提供 `Solo / Guarded / Fleet` 三档预设。胶囊会感知对话是否仍在生成、跑命令或等待子代理（`isConversationBusy`），仅在代理停下等待用户输入时才安静弹出提示。

| 预设档位 | 跨模型审查 (`opusGateMode`) | 自动压缩 (`autoCompactMode`) | 停稳核验 (`fleetVerifyMode`) | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| `solo` | `off` | `semi` | `off` | 探索性实验、写文档、零打扰 |
| `guarded` *(默认)* | `semi` | `semi` | `semi` | 日常工程开发与非阻断护栏 |
| `fleet` | `semi`（可单次切换） | `auto` | `auto` | 多仓并行协作与长时间后台任务 |

---

## 异常中断静默续跑（Resume）

遇到流式生成中途断连或请求超时时，`resume-detector.mjs` 从本机 SQLite 状态精准识别“未完成中断”（同时严格放行已完成的裸 `/compact` 压缩检查点），通过分割线或胶囊提示一键续跑，不在正文里塞入冗余指令。

---

## 趁热缓存后台自动压缩（Auto-Compact）

Prompt Cache 在长等待后极易过期导致全量重读。`auto-compact-runner.mjs` 在满足条件时趁缓存仍热于后台触发 `/compact`，并强制受 `classifyQuietBoundary()` **安静边界守卫** 约束：
- **允许触发**：常规停稳高水位压缩、后台常驻进程（`isDaemon: true`）或无条件长定时器/Cron 等待（默认 `>= 300s`）。
- **严格拦截（Fail-Closed）**：有非守护命令运行中、子代理或 Workflow 活跃、存在审批/提问/`exit_plan_mode` 待确认、短定时器或带 `TimerCondition` 的定时器、以及子代理本身会话。

若 60 秒内未在数据库观测到新的 `step_type = 23` 检查点，系统会自动回滚此次计数与冷却状态。

---

## 跨模型与 Plan-Mode 审查门禁

`maga-opus-gate` 在 `plan / risk / debug / stop` 四个语义关口拉起只读审查员（`claude-opus-5-5-high` 或 `gemini-4-carbon-high`）：

- **Plan-Mode 自动门禁（`exit_plan_mode`）**：`auto` 模式下针对复杂多步计划每阶段拦截一次执行跨模型审查并保留计划快照；`semi` 或降级模式下则转为不阻断建议胶囊。
- **配额熔断与 Carbon High 兜底**：`opus-budget.mjs` 实时监测 Claude 5h/周剩余额度；到达下限后，胶囊弹出 **`使用 Carbon High 审查`** 一键按钮（或开启 `opusGateCarbonFallback` 后自动降级，已处于 Carbon/Opus 模型自身时自动跳过自审）。
- **跨阶段热复用**：多阶段评审保持 `waiting` 审查员存活（零闲置 Token），仅向其增补修复 Diff，全部通过后才统一退场并 `--clear`。
