# 本次工作站交付边界

记录日期：2026-11-04。本文区分代码已适配、真实连接已验证、需要用户配置和仅作参考的内容。最终构建、回归、五个 MCP 服务与审批 UI 结果见 [最终验收记录](../verification-2026-11-04.md)，不沿用 2026-11-03 的历史通过数作为新增功能验证。

## 已实现与实测证据

| 能力 | 当前实现 | 证据及限制 |
| --- | --- | --- |
| 模型连接 | 13 个来源配方；Chat Completions、Responses、Anthropic Messages 三种服务端 transport；发现、生成及合法函数调用探测 | 配方和代码不是真实模型成功证据。当前没有已配置的模型 API，因此本次尚未验证真实模型推理、工具循环和费用 |
| 专业分工 | 7 个 profile，明确指令、工具授权与步数 | 真实登录后的能力 API 返回 7 个；它们是工作台的任务分工，不是 7 个外部产品进程 |
| Skills | 7 个 active 内置技能，支持任务选择与同一路径执行；另有 20 个 reserved 槽位 | 真实能力 API 返回 7 个 active；注册工具或保存连接不能证明媒体、数据或上游凭据有效 |
| 内部多 Agent | 当前连接/模型执行主任务、专家与汇总；继承并收窄工具范围；限制递归、委派及总调用数；报告未完成 | 实现与协议测试属于本地证据；没有真实模型凭据时不能称已完成真实多专家推理 |
| 远程 MCP 客户端 | 租户持久化、加密 Authorization、Streamable HTTP initialize/list/call、schema 校验、审批、取消与网络限制 | 当前仅远程 HTTP；不支持 stdio、浏览器 OAuth、sampling 或 elicitation。来源声明只读不代替审批 |
| 公共 MCP 连接 | 当前租户已持久化 5 个 connected 服务、16 个工具；五次真实只读 tools/call 均成功 | `2026-11-04T08:43:43Z` 最终调用检查 5/5 通过，详见 [最终验收](../verification-2026-11-04.md#真实-mcp-与能力目录)；前三个文档服务的早期记录仍保留于 [MCP 证据](remote-mcp.md#本次真实握手记录)。管理脚本调用不替代模型与审批完整循环 |
| 能力/连接页面 | `/agents`、聊天分工与技能选择、模型连接配方、MCP 连接及工具 schema | 目录状态来自 API；1440px / 390px 布局、搜索、预留切换、缺少模型校验和连接表单通过检查，见 [页面验收](../verification-2026-11-04.md#页面与真实审批记录) |
| 知识画布 | ChatGraph 独立服务 adapter；无模型的原文 schema-v2 项目与来源导出 | 当前主 API 至 ChatGraph 未连接，页面 AI 结构化禁用；当前无会话，未在页面执行离线整理。此前独立 outline 服务验收不代表主 API 在线联通；部署配置后仍需验收，见 [最终记录](../verification-2026-11-04.md#尚未验证的边界) |
| 创作画布 | 独立 GenScape 嵌入、固定健康检查、离线回退与精确嵌入来源 | GenScape 自有登录与模型配置；不是工作台 SSO，不自动继承模型 key；商业许可独立 |

以上 smoke 由主执行者通过项目真实 API 和本地 PostgreSQL 执行，未用 mock 响应替代外部 MCP 握手。本研究任务本身不额外创建账号、读取密钥或调用付费模型。

## 需要用户部署、凭据或授权

| 对象 | 用户拿到项目后需要做什么 |
| --- | --- |
| 云模型 / 本地模型 | 配置实际模型连接、合法 key 与模型 ID；分别完成发现、生成与工具调用测试。账户配额和模型支持由上游决定 |
| Magpie / Sub2API / LiteLLM / CC Switch 代理 | 自行部署或启动；在工作台填真实 endpoint 与网关凭据。本地网络由部署者精确允许，不由浏览器放宽 |
| 需要 key 的 MCP | 按服务说明提供自己的 Authorization，真实握手；OAuth-only 服务当前不能仅靠此表单完成授权 |
| 图像 / 视频 / 业务数据 | 配置该工具独立的服务与数据权限。文本模型连接不自动满足这些依赖 |
| ChatGraph AI | 单独配置 ChatGraph 模型服务；hosted Cookie 登录需受控认证代理，不共享工作台 token |
| GenScape | 按自身安装向导创建管理员和模型渠道，确认许可及允许嵌入来源；不能把 BUSL 宿主混入 MIT 开源包 |

## 已研究，尚未实现运行接入

| 项目 | 已核实内容 | 尚未交付的部分 |
| --- | --- | --- |
| Codex | 官方 app-server / SDK、线程/turn/审批/事件契约 | 受控进程 adapter、账号登录桥、原生恢复与产物桥接；没有复制官方认证文件 |
| Kimi Code | 当前新仓库、MIT、ACP/MCP/Skills 与 Windows 条件 | CLI 安装运行、ACP 会话/审批/取消 adapter；Moonshot 模型配方不等于 Kimi Code 已接入 |
| DeepSeek Harness | 官方 MIT 开发预览、SDK 与协议、外部子 Agent 边界 | 固定版本运行、SDK 进程隔离与会话/审批/产物 adapter；DeepSeek 模型配方不等于 DSH 已接入 |
| Archify DSH Skill | 社区 bundle 的版本与来源 | 当前 DSH 兼容验证、安装和 Produced Files 索引；不能称 DeepSeek 官方插件 |
| FlowGram / EvoAgent OS / HarnessLab / ContextForge | 公开仓库、许可与可复用模块 | 原生工作流替换、独立控制面/网关部署和执行契约；目录条目不是在线服务 |
| WorkBuddy | 腾讯官方产品、项目/任务/技能/产物设计 | 仅产品参考与官方外部入口；未发现授权复制整体产品的开源实现或可嵌入 SDK |
| Codex++ / CC Switch 桌面 | 来源、许可、外部工具及代理接口 | 桌面仍需单独安装；没有静默接管 CLI 配置或导入订阅凭据 |

具体固定提交、许可与官方来源见 [Agent 产品](agent-products.md)、[外部运行时契约](integration-contracts.md)、[可复用模块](reusable-modules.md)和 [远程 MCP](remote-mcp.md)。后续要把一项提升为“运行已验证”，必须记录实际版本、环境、请求路径、时间及失败/权限边界。
