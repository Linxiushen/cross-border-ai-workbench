# Agent 工作站：能力、连接与执行契约

本次实现将模型连接、专业 Agent、可执行技能和远程 MCP 工具接入同一个任务运行时。项目仍然支持原有创作画布、业务模块和工作流；不同服务的凭据与许可边界保持独立。

## 使用流程

1. 在 **模型与连接** 选择供应商配方，填写真实 Base URL、API key 和模型 ID。发现模型仅验证清单接口；生成测试验证生成；工具调用测试验证模型实际返回合法函数调用，不执行外部工具。
2. 在 **MCP 连接** 添加公开文档服务或自己的业务工具。只有真实握手和 `tools/list` 成功后才显示已连接。配置变更后需重新握手。
3. 在 **Agent 与技能** 选择专业分工和最多四个任务技能，跳转任务页面选择模型，提交目标。外部工具调用在执行前向当前用户请求确认。
4. 在任务轨道查看模型、计划、工具参数、审批、结果与错误。取消操作向模型请求及外部 MCP 请求传递中止信号。会话与最终内容沿用原有持久化路径。

## 模型接口

| 协议 | 实际请求 | 主要用途 |
| --- | --- | --- |
| OpenAI Chat Completions | `POST .../chat/completions`，SSE | DeepSeek、Moonshot、Qwen、Gemini 兼容入口、OpenRouter、Ollama 和兼容网关 |
| OpenAI Responses | `POST .../responses`，SSE | OpenAI 原生文本、图片输入和函数调用；`store:false` |
| Anthropic Messages | `POST .../messages`，SSE | Anthropic 与提供该协议的代理 |

供应商配方用于正确填入接口，不代表账户已具备某个模型、额度或工具调用权限。模型 ID 来自用户自己的上游清单，也可手动填写。图像、视频、嵌入与业务数据服务保留各自配置；不能用一个文本模型 key 代替所有服务密钥。

DeepSeek 配方以 `source=deepseek` 标记，工具工作流显式使用 `thinking: {type:"disabled"}`。其官方 thinking API 对历史 `reasoning_content` 有额外要求，本工作站不把推理内容发送到前端或存入普通会话历史。经其他自定义代理使用此类模型时，应在代理端禁用有此历史依赖的模式，或另行实现专门的安全状态适配。

## Agent 与技能

分工包含通用助手、研究分析师、编程工程师、内容编辑、数据分析师、创意设计师和多 Agent 协调员。分工拥有明确的系统指令、工具授权范围、模型能力要求与执行步数上限。

技能包含实际工作指令和工具范围。多技能与分工的工具授权取交集；支持外部工具的技能还必须获得对应分工、当前租户连接与父任务工具范围的授权。技能不会因为写在提示词中而获得额外权限。

网关模式下所有规划、主任务、专家子任务和汇总均使用当前明确选择的连接与模型。专门依赖其他全局模型配置的旧工具不自动进入新的专业分工。子任务委派有数量上限；子任务不能继续无限递归委派。

## 真实 MCP 客户端

客户端实现 Streamable HTTP JSON-RPC 的 `initialize`、`notifications/initialized`、`tools/list`、`tools/call`，保留协议版本与会话头，处理 JSON / SSE 返回以及工具列表分页。

连接与工具清单按租户存储；凭据在服务端加密，仅返回是否已配置。所有配置写操作需租户 owner 或 admin。远程工具的只读声明只是来源信息，不能替代执行前确认。工具通过现有 dispatcher、审批与事件通道运行，不另开绕过审批的调用接口。

出站 HTTP 复用 IP 校验、DNS pinning、禁止重定向、请求超时、取消和响应上限。默认拒绝私网与保留地址。确需连接已部署的本地代理时，由部署者在 `MODEL_GATEWAY_ALLOWED_ORIGINS` 指定精确来源；不要使用通配来源。

旧版本明文 MCP 凭据不自动继续使用。连接页会显示需要重新保存，管理员重新填写后以新格式加密存储。

## 产品与开源模块边界

- Kimi Code、Codex、WorkBuddy 和 DeepSeek Harness 的官方现状、交互模式和协议差异见 [产品研究](research/agent-products.md)。
- 本次学习并应用明确任务分工、可检查技能、工具审批、流式执行、取消和模型可选择等交互。
- Codex app-server、Kimi ACP、DSH SDK 不等同于 OpenAI 兼容模型接口。本次没有把这些独立桌面/本地 Agent 冒充成已部署的嵌入运行时。
- GenScape 通过独立应用接入画布，ChatGraph 通过既有契约接入知识画布。它们的模型配置与许可仍按各自项目执行。
- Sub2API、Magpie、CC Switch 和 LiteLLM 配方连接已有部署，不会自动安装或启动第三方软件。

## API 入口

以下业务接口沿用 `/api/v1` 前缀与 JWT 身份验证：

| 入口 | 契约 |
| --- | --- |
| `GET /model-gateway/providers` | 已核对来源的模型连接配方 |
| `GET /model-gateway/connections` | 当前租户脱敏连接信息 |
| `POST /model-gateway/connections/:id/test` | 可选 `{modelId,toolCalling:true}`；真实少量模型用量 |
| `GET /mcp-client/catalog` | MCP 配方；来源核对与真实状态分开 |
| `GET /mcp-client/servers` | 当前租户远程连接和实际发现的工具 |
| `POST /mcp-client/servers/:id/test` | 真实协议握手及工具发现 |
| `GET /agent/capabilities` | 分工、技能、依赖与注册工具 |
| `POST /agent/converse` | `connectionId`、`modelId`、`profileId`、`skillKeys[]` 与任务内容；SSE 事件 |
| `POST /skills/:key/run` | 同一网关运行时；交互审批任务应使用对话 SSE 入口 |

## 可复现检查

本次测试、构建、五个真实 MCP 服务、桌面/移动布局及数据库审批 UI 的结果与未验证边界见 [2026-11-04 最终验收记录](./verification-2026-11-04.md)。

`node ops/workstation/smoke-capabilities.mjs` 检查本地健康。设置 `WORKSTATION_SMOKE_EMAIL` 与 `WORKSTATION_SMOKE_PASSWORD` 后增加真实登录、能力、供应商与连接检查。脚本仅允许回环地址，不输出 token 或密码。

加 `--provision-public-mcp` 会为当前租户添加或重新握手 DeepWiki、Microsoft Learn 与 OpenAI Docs 三个公开无 key 服务，不调用模型，也不执行远端写工具。服务是否成功以脚本和连接页实测为准。

再加 `--include-keyless-search` 可添加 Exa 与 Firecrawl 的公开限额端点。本次已实测共五个服务的握手和只读调用；匿名额度与可用工具仍由上游决定。`node --env-file=apps/api/.env ops/workstation/smoke-mcp-tools.mjs --include-keyless-search` 通过产品服务校验连接、工具与参数，然后执行明确的公开只读样例，不调用模型，也不替代 Agent 审批验收。

聊天轨道会展示本次工具确认卡，允许检查参数、允许或拒绝；刷新会话后可恢复仍有效的审批记录。停止任务、审批过期、工具错误与实际完成具有不同状态。权限与截止时间由后端复核，前端按钮不能扩大授权。

当前任务在页面 SSE 断开时取消，刷新或离开不提供后台续跑；审批记录恢复也不会重新启动模型。完成前取消的部分正文仅在当前页面显示，不写入消息历史。后台持久化任务需要独立运行器适配。

附件以数据库中已确认的当前租户资产为准，客户端不能自填任意下载 URL。历史附件也重新校验，下载禁止重定向并受大小、超时与取消限制。Responses 的私有推理项目仅在本轮内存上下文中回放，普通会话记录和 SSE 不包含这些项目。

定向协议测试、网关 SSE 测试、Agent 授权/委派测试与生产构建结果应随交付记录在验证文档中。需要密钥的云模型不能因模拟测试通过而宣称真实生成已验证。
