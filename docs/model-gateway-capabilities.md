# 模型网关能力与 Agent 兼容性

调研和实现日期：2026-11-11。能力声明与实际运行验证是两类证据，不能把 `/models` 成功等同于 Agent 已经可用。

## 当前行为

- 保留 OpenAI Chat Completions、Anthropic Messages、OpenAI Responses 三种协议。连接和模型在一轮任务及其子任务中保持一致。
- 发现模型时，只读取服务明确返回的能力、上下文和输出上限，不根据模型名称推测。没有元数据的模型标记为未知。
- 管理员可逐模型设置工具、视觉、上下文、最大输出、推理强度和 Chat 输出参数名称。在「模型与连接 → 模型能力与上下文配置」中编辑。
- 工具测试包含两次真实模型请求：请求模型调用无副作用的本地 echo；回传一次性随机输出；要求模型续答该输出。只返回函数调用、没有正确读取工具结果时，测试失败。
- 连接测试复用实际 Agent 的 SSE transport、协议参数与私有上下文重放，不再使用 `stream:false` 或强制 `tool_choice`。默认自动选工具，仍严格校验唯一 echo 调用及一次性结果；两次请求共用 180 秒截止时间且不自动重试。
- 工具测试不访问 MCP、业务工具、文件或第三方业务服务。手动运行会消耗上游模型额度；本轮开发仅使用本地假模型服务测试。
- 工具能力明确为 false 时，在 Agent 的模型/工具调用之前拒绝执行，显示可操作的切换模型提示。未知能力允许沿用旧连接，但不会显示为已验证。
- 工具验证结果按模型保存。一个模型通过，不会自动把同连接所有模型标记为通过。修改端点、协议、凭据或该模型配置后，旧证据失效；验证中途配置变化时丢弃结果。

## API 和存储兼容

无需迁移数据库。`TenantModelConnection.models` 兼容原有字符串数组，也可保存：

```json
[
  {
    "id": "my-model-alias",
    "providerCapabilities": { "toolCalling": true, "contextWindowTokens": 128000 },
    "capabilities": { "maxOutputTokens": 2048, "reasoningEffort": "low" },
    "toolProbe": { "status": "passed", "testedAt": "2026-11-11T00:00:00.000Z" }
  }
]
```

连接响应仍包含 `models: string[]`，新增 `modelCapabilities[]`。模型列表与内部解析对象包含 `capabilities`：

| 字段 | 含义 |
| --- | --- |
| `toolCalling` / `vision` | true 为明确声明支持，false 为明确声明不支持，null 为未知。工具闭环通过也可确认工具支持。 |
| `toolCallingVerified` | 只有完整工具闭环通过时为 true。 |
| `toolProbeStatus` | `untested`、`passed`、`failed`。网络、鉴权或额度故障导致失败，不等于模型永久不支持工具。 |
| `contextWindowTokens` / `maxInputTokens` / `maxOutputTokens` | 精确模型的总窗口、独立输入上限和输出预算，分别约束实际运行。 |
| `reasoningEffort` | 可选。只选上游明确接受的档位。 |
| `enableThinking` | 可选布尔值。仅百炼 Chat 连接映射顶层 `enable_thinking`；省略跟随服务默认，false 明确关闭。 |
| `outputTokenParameter` | Chat 的 `max_tokens` 或 `max_completion_tokens`，支持别名/代理的显式覆盖。 |

`PUT /api/v1/model-gateway/connections/:id` 接受 `modelConfigs` 数组；每项含 `modelId` 和上述可配置字段。更新只替换该模型的人工覆盖，保留其他模型；省略字段恢复服务声明/默认值。客户端不能提交工具测试成功证据。导出连接保留能力配置，但不导出凭据、私有推理或验证证据。

## 协议处理

| 来源 | 已采用的协议事实与工程处理 |
| --- | --- |
| OpenAI | Responses 使用 `max_output_tokens` 和 `reasoning.effort`；Chat 默认使用 `max_completion_tokens`。工具结果与工具调用 ID 对应。Responses 的推理输出按原顺序随下一次请求重放，`store: false`。 |
| Anthropic | Messages 的工具结果是下一条 user 消息中的 `tool_result` 块；并行工具结果合并到同一条消息。输出参数使用 `max_tokens`，不盲目传入 OpenAI 推理字段。 |
| OpenRouter | 使用 `supported_parameters`、`architecture.input_modalities`、`context_length`、`top_provider.max_completion_tokens`。带工具请求设置 `provider.require_parameters: true`；推理强度使用统一 `reasoning.effort`。Chat 的 `reasoning_details` 签名块按接收顺序保留，仅在当前运行的工具续答中重放。 |
| Ollama | 通过其 OpenAI 兼容入口接入。只有模型元数据明确列出 `tools`/`vision` 才声明能力，不能把本地所有模型视为工具模型；工具探测不强制发送可能不受支持的 `tool_choice`。 |
| LiteLLM | 借鉴逐模型能力判断，不依据网关品牌泛化能力。读取部署返回的显式 `supports_function_calling`、`supports_vision` 和 token 限制；没有暴露元数据时可人工配置并运行工具闭环测试。 |
| 百炼 | 显式 `dashscope`、`aliyun`、`bailian` 来源的 Chat 连接支持逐模型思考开关。Qwen、DeepSeek、Kimi 各型号的默认思考、可用推理强度与参数不同；仅思考模型不能统一关闭。支持的新模型可明确选 `max_completion_tokens` 限制思考与回答合计，旧 `max_tokens` 在部分模型只限制回答。 |

私有推理和签名不作为可见回复，不写入 SSE，不持久化为聊天内容。上下文估算包含这些瞬态协议内容，防止工具续答超窗。

Responses 启用推理时显式请求 `reasoning.encrypted_content`。工具续答保留完整原始输出项及其顺序，包括签名、加密内容、摘要、content 和服务商私有字段。如果终止响应丢失已收到的推理项或私有字段，或只发出推理 delta 而没有可完整重放的输出项，会在工具执行或续答前报错，不自行拼造或丢弃协议状态。

## 凭据主密钥初始化

在仓库根目录执行 `node ops/configure-model-key.mjs --check` 可只读检查现有密钥和加密数据。首次部署再执行 `node ops/configure-model-key.mjs`：脚本仅在数据库可核查、没有待恢复的历史密文且没有现有主密钥时，生成 256 位随机密钥并独占创建 `apps/api/.env.gateway`。该文件已被 Git 忽略，脚本不回显密钥、不覆盖现有文件、不修改数据库、不重启服务。

API 按 `.env`、`.env.gateway` 顺序加载，进程环境变量优先。已有有效 `MODEL_GATEWAY_MASTER_KEY` 或兼容的 `BYOK_MASTER_KEY` 会被保留；已有密文但原密钥丢失、密钥不匹配或数据库不可访问时拒绝生成替代密钥。应将该稳定文件通过自己的安全密钥管理流程备份，切勿提交到 Git；恢复历史数据需要原密钥。新文件须在下一次正常 API 启动后生效。生产 BYOK 仍须单独配置其稳定主密钥。

## 上下文和响应速度

网关使用独立、精简的默认系统提示词，保留不可信资料边界、数据来源、用户授权、审批和隐私约束。具体业务指引来自当前选择的 Agent 分工、Skills 及实际暴露的工具 schema，不再每轮注入旧版全工具目录、无关业务阈值和重复中英文说明，也不承诺当前没有提供的联网或媒体能力。显式请求级 `systemPrompt` 覆盖继续有效，上下文信任规则仍单独附加。

模型配置的上下文窗口会进入实际裁剪预算；精确模型 ID 的部署窗口策略可以进一步收紧预算，部署级最大输入限制保持有效。无配置时仍采用保守默认窗口，不按模型家族猜测。

服务明确返回的独立 `maxInputTokens` 同时约束输入预算，不把总上下文窗口当作可用输入。百炼原生目录只访问已配置官方同源已知路径，最多四页、每页 100 条，并保留完整/截断状态；兼容目录成功时按精确 ID 补声明，失败时仅回退明确声明文本输入、文本输出及 function-calling 的候选。媒体/embedding 不会从该回退批量进入 Agent。原生目录失败不会丢弃可用的兼容目录，能力声明始终不等于验证通过。

实际输出预算取 Agent 上限、模型输出上限和小窗口安全预留中的较小值。可为支持推理强度的模型设置 low/minimal，以权衡响应时间与推理质量；并非所有模型接受所有档位，不会自动降档、改模型或重试可能产生副作用的任务。

`AGENT_RUNTIME` 平台默认运行时仅接受已实现的 `mock` 或 `anthropic`。旧值 `openai` 现在明确报错并提示通过模型网关配置，不再静默回退到模拟 Agent。选择具体网关连接时，仍由真实网关驱动该次请求。

技能声明的硬工具依赖及所有可用替代工具，在权限过滤后优先保留，不因语义裁剪或外部工具挤占而消失；不会扩大所选角色、技能交集或父任务授权。必需工具本身超过 64 个时明确拒绝并要求缩小技能选择。

独立 Skill 执行无法显示交互审批时，在模型请求前移除需要审批的内置和外部工具；普通 Agent 对话继续提供并按既有审批流程执行。模型自行请求本轮未提供工具时仍拒绝执行。

## 验证与边界

自动测试通过本地 HTTP 假模型服务验证三种协议的完整工具闭环、一次性输出校验、Responses 推理重放、OpenRouter 签名与参数、显式能力拒绝、配置变更保护及预算。没有借此宣称所有远程模型或代理均兼容。

`gateway-agent.integration.spec.ts` 还把真实 `ModelGatewayService`、Agent 运行时、HTTP transport、工具注册表和 dispatcher 串联，验证两次 HTTP 模型请求、无副作用的本地工具实际执行及结果回传；覆盖角色权限、运行租约、上下文/输出预算和私有推理不向 SSE 泄漏。密钥脚本的八项隔离测试已接入 CI，测试不连接生产数据库或输出真实凭据。

工具闭环属于小规模协议检查，不能证明某模型的业务能力、所有 JSON Schema 特性或长期稳定性。生产接入仍应按实际模型、网关版本、权限和额度进行验收。原生 Ollama `/api/chat`、音视频模型、自动导入 LiteLLM `/model/info`、Anthropic 扩展 thinking 的主动配置不在当前支持范围内。

## 调研来源

- [OpenAI Function calling](https://developers.openai.com/api/docs/guides/function-calling)：函数调用、工具结果和推理项续接。
- [OpenAI Reasoning](https://developers.openai.com/api/docs/guides/reasoning)：推理预算、stateless reasoning 重放。
- [Anthropic Define tools](https://docs.anthropic.com/en/docs/agents-and-tools/tool-use/implement-tool-use)：Messages 工具定义与工具结果。
- [OpenRouter Tool calling](https://openrouter.ai/docs/guides/features/tool-calling)：每次请求保留 tools、工具结果续答。
- [OpenRouter Models](https://openrouter.ai/docs/api-reference/models/get-models)：支持参数、模态、上下文和输出元数据。
- [OpenRouter Reasoning tokens](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens)：统一 reasoning 参数、`reasoning_details` 顺序与签名保留。
- [Ollama Tool calling](https://docs.ollama.com/capabilities/tool-calling)：只有支持工具的模型可进入工具循环。
- [Ollama API types · GitHub](https://github.com/ollama/ollama/blob/main/api/types.go)：逐模型 capabilities 和模型详情结构。
- [LiteLLM Function calling](https://docs.litellm.ai/docs/completion/function_call)：逐模型工具及并行工具能力查询。
- [LiteLLM capability helpers · GitHub](https://github.com/BerriAI/litellm/blob/main/litellm/utils.py)：`supports_function_calling` 和独立的并行工具能力判断。
- [百炼 Chat Completions 参数](https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions)：`enable_thinking`、推理档位和输出参数的逐模型差异。
- [百炼 Function Calling](https://help.aliyun.com/zh/model-studio/qwen-function-calling)：思考模式的 `tool_choice` 限制及私有推理续答。
- [百炼深度思考](https://help.aliyun.com/zh/model-studio/deep-thinking)：混合/仅思考模式及只支持流式输出的模型。
- [百炼 DeepSeek](https://help.aliyun.com/zh/model-studio/deepseek-api)、[百炼 Kimi](https://help.aliyun.com/zh/model-studio/kimi-api)：模型默认值与可用参数。
