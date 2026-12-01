# 外部 Agent 运行时与模型状态契约

资料核验：2026-11-04。本文记录后续适配必须满足的契约，不代表外部运行时已经启动。当前实际交付状态另见 [交付边界](delivery-boundaries.md)。

## 三类接口不能互相替代

| 接口 | 管理的对象 | 当前工作台状态 |
| --- | --- | --- |
| 模型 API：Chat Completions / Responses / Messages | 文本、图片输入、函数调用和用量 | 已有服务端 transport，账户与模型需用户配置和测试 |
| MCP | 外部工具的发现、参数、调用和结果 | 已有租户远程 Streamable HTTP 客户端 |
| Agent 会话协议：Codex app-server / Kimi ACP / DSH SDK | 运行时进程、会话、审批、事件、恢复与产物 | 已研究，尚未实现并运行独立运行时适配 |

一个网关能转发模型请求，不会因此获得某个 Agent 的本地文件、会话恢复、订阅身份或沙箱。一个 Agent 能连接 MCP，也不表示它自身可以作为 MCP Agent 服务被本工作台调用。

## DeepSeek Harness：固定版本和进程所有权

官方仓库 [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)，MIT。核验快照为 `8bd073392eef6f54e921a093b95076248eb08cbb`；该快照的 CLI 为 `0.2.2-alpha.3`、要求 Node.js ≥24.9.0。读取时 [npm 元数据](https://registry.npmjs.org/@deepseek-ai%2fdsh) 的 `latest` 为 `0.2.1-rc.5`，**默认分支 alpha 文档不能直接充当已发布 latest 的兼容证明**。

主要一手依据：固定快照的 [SDK client README](https://github.com/deepseek-ai/deepseek-harness/blob/8bd073392eef6f54e921a093b95076248eb08cbb/packages/sdk/client/README.md)、[protocol README](https://github.com/deepseek-ai/deepseek-harness/blob/8bd073392eef6f54e921a093b95076248eb08cbb/packages/sdk/protocol/README.md)、[MCP 子系统](https://github.com/deepseek-ai/deepseek-harness/blob/8bd073392eef6f54e921a093b95076248eb08cbb/docs/subsystems/mcp.md)和 [SAFETY](https://github.com/deepseek-ai/deepseek-harness/blob/8bd073392eef6f54e921a093b95076248eb08cbb/SAFETY.md)。官方明确为开发预览、可能破坏兼容，未完成生产级安全审计。

| 契约 | 已核实事实 | 工作台适配要求 |
| --- | --- | --- |
| 进程 | `@deepseek-ai/dsh-sdk-client` 的 `DeepSeekHarness` 托管同版本运行时或显式 `dshBin`，stdio JSON-RPC | 服务端拥有子进程，固定版本；每个隔离域使用明确的 `dshHome` 与工作区 |
| 会话入队 | `session/prompt` 的确认是 durable enqueue receipt | 不能将入队成功显示成模型完成；等待最终事件和明确 finish reason |
| 输出归属 | `run()` 的 `finalResponse` 是活动区间最后提交的 root assistant 文本；重叠 steering 会影响因果归属 | 同一会话串行化或完整跟踪活动区间，避免把别的输入响应归给当前任务 |
| 恢复 | `resumeSession(id)` 要求原持久化 home；缺失、不兼容或占用会拒绝 | 不静默另建会话冒充恢复成功；显示恢复失败 |
| 审批 | 需提前启用 `approvalRequests:true` 并注册 `onRequest`；无 handler 失败关闭 | 将 `allowed-once` / `rejected` / `cancelled` 映射到真实用户决策，不能自动允许 |
| 问题 | 原生 user questions 有 request/session ID、问题集合与 AbortSignal | 用户作答与工具授权分离；空答案或失效答案不是审批 |
| 事件 | `session.event` 可覆盖运行时全部会话，SDK 自身按 lineage 筛选 | 在服务端按租户与会话再次过滤，不能把原始全局通知流直接给浏览器 |
| 等待 | `session/wait` 可等待受管理子任务，不等于仅 root idle | 最终状态包含后代工作是否完成，不能只看主 Agent 暂停 |
| 取消 | 当前 protocol 没有 per-session cancel / close 方法；client 通过关闭自身运行时放弃工作 | 不承诺精细会话取消。隔离进程所有权，防止停止一个任务杀掉其他租户工作 |
| 关闭 | client 按 shutdown/EOF/SIGTERM/SIGKILL 阶段回收进程 | 运行时退出后登记中断，超时和观察者错误不意味着执行回滚 |
| 环境 | 低层 client 显式 `env` 替换完整环境 | 构造最小需要的进程环境，禁止默认复制全部服务凭据 |

该快照 MCP 支持 stdio / Streamable HTTP 和动态工具发现；MCP prompts、human-input elicitation、task execution、resource subscriptions 尚不支持。不要用“支持 MCP”概括成支持所有 MCP 扩展。

## DSH 的外部子 Agent 是独立的一次任务

- [DSH Codex backend](https://github.com/deepseek-ai/deepseek-harness/blob/8bd073392eef6f54e921a093b95076248eb08cbb/packages/subagent/subagent-codex/README.md)使用独立 Codex app-server：新进程、新线程、一个 turn，只取最终答复；该适配不提供进度流、会话池、持久化或 resume。它记录的 Codex 基线 `0.153.4` 是该 adapter 的测试范围，不是 Codex 官方能力上限。
- [DSH ACP backend](https://github.com/deepseek-ai/deepseek-harness/blob/8bd073392eef6f54e921a093b95076248eb08cbb/packages/subagent/subagent-acp/README.md)为新进程和新会话，仅共享 cwd；一项任务，无 follow-up/resume。权限使用自动 allow/reject，默认 reject，**不向宿主转发人工审批**。不能直接把它接成工作台可交互审批的多轮专家。
- 外部运行时保留自己的模型、工具、配置和认证权威，不能假设继承 DSH 的工具权限或订阅身份。共享 cwd 也不是共享上下文，更不构成文件权限隔离。

因此，后续可先实现清楚标注的单次外部任务 adapter；若要求统一会话、审批、流式事件和恢复，应直接建立对应协议的完整宿主，而不是给一次任务 adapter 更换 UI 名称。

## Codex / Kimi 的宿主契约

Codex 仅依据 [官方 app-server](https://learn.chatgpt.com/docs/app-server.md)、[SDK](https://learn.chatgpt.com/docs/codex-sdk.md)和 [子 Agent](https://learn.chatgpt.com/docs/agent-configuration/subagents.md)文档：通过初始化、线程与 turn 方法管理事件和审批；旧 `codex mcp-server` 已移除。TCP WebSocket 仍标为 experimental / unsupported，首版优先受控 stdio。宿主需按实际安装版本生成 schema，不能直接假设线上最新字段适用。自定义 Agent 指令不等于只读沙箱。

Kimi 应使用当前 [MoonshotAI/kimi-code](https://github.com/MoonshotAI/kimi-code) 的 [ACP 契约](https://github.com/MoonshotAI/kimi-code/blob/6974ac880d405d5565a2189925f3bef6daea6892/docs/en/reference/kimi-acp.md)：`kimi acp`、JSON-RPC、会话建立/恢复/分叉、流式 prompt、取消与权限请求。旧 Python `kimi-cli` 已归档。Windows Git Bash 与当前 source runtime 条件需单独满足，不能沿用工作台 Node 版本承诺。

两者后续适配都必须验证：进程退出、重复 prompt、取消中审批、会话占用、恢复失败、工作区越界、租户事件隔离和产物归属。当前工作台内部同模型专家委派不包含这些外部进程能力。

## DeepSeek thinking 与工具历史

一手依据为已实际读取的 [DeepSeek Thinking Mode](https://api-docs.deepseek.com/guides/thinking_mode)、[Tool Calls](https://api-docs.deepseek.com/guides/tool_calls)。当前官方说明：请求带 `tools` 时，所有历史轮次的 `reasoning_content` 必须完整回传，包括未发生工具调用的轮次；不正确回传会返回 400。未带 `tools` 的请求不要求回传，该字段即使传入也被忽略。

这意味着仅在一次 HTTP/SSE 循环内临时保留推理字段，无法保证从仅存可见文本的旧会话恢复工具调用。普通会话数据库的“用户/助手文本”也不能充当完整 provider protocol history。

当前实现对官方 `source=deepseek` 配方显式发送 `thinking: {type:"disabled"}`，保持普通工具模式；私有推理内容不发送到前端，不写入普通历史。此行为是兼容设计，尚不代表真实账号的生成已经通过。自定义网关若继续暴露启用 thinking 且依赖私有历史的模型，需要网关端转换或另做受控状态 adapter；不能用空推理字段、伪造工具历史或自动切换模型绕过协议错误。

## OpenAI Responses 的不透明推理项

2026-11-04 补充实际读取 [OpenAI Reasoning](https://developers.openai.com/api/docs/guides/reasoning)与 [Function calling](https://developers.openai.com/api/docs/guides/function-calling)：reasoning 模型在工具调用响应中返回的 reasoning items 也必须随工具结果传回。连续多次函数调用时，应保留最近一条 user 消息以来的 reasoning、function_call 和 function_call_output 项及顺序；仅将输出重新拼成可见文本与函数名会丢失协议状态。

当前官方 reasoning 页说明，`store:false` 或 ZDR 的 stateless 模式下，output reasoning items 默认包含 `encrypted_content`。旧 `include:["reasoning.encrypted_content"]` 仍被接受用于兼容，但当前已经不必显式设置。该字段是不透明加密状态，不是可展示的原始思考过程。官方 Python 示例直接扩展 `response.output`；JavaScript 使用 `toResponseInputItems(response.output)` 转为可重放输入，并明确保留 assistant phase。

后续 transport 应在服务端内存保存并按协议重放完整的允许输出项，将每项 `function_call_output.call_id` 对应回原调用；不把推理项、密文或 provider 内部状态加入前端事件和普通会话消息。模型/网关具体支持仍需实测；不能从文档新行为推定所有旧代理已经兼容，也不能声称本次已配置真实模型账号。
