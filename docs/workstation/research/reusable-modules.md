# 公开仓库的可复用模块与排除项

取证日期：2026-11-04 15:16–15:30 +08:00。采用用户可访问的公开仓库 metadata、README、LICENSE、接口路由和本地只读 checkout。未把账号下的私有仓库全量清单写入公开文档，未执行第三方项目代码。

## 网关与桌面配置：四个项目各自承担什么

| 来源与固定快照 | 许可证据 | 可复用能力与接入 | 明确不采用的方式 |
| --- | --- | --- | --- |
| [yetone/magpie](https://github.com/yetone/magpie/tree/c0d4f17a343c957a6e89aa365571f49fcb8237a4)，本地快照 `c0d4f17a343c957a6e89aa365571f49fcb8237a4` | 本地根 LICENSE：MIT，yetone | 模型路由与多协议数据面，独立服务；默认本地 3425，OpenAI base 加 `/v1` | 不是 `Blinue/Magpie` 窗口缩放器；不借接入之名自动扫描/搬运订阅登录 |
| [Linxiushen/sub2api](https://github.com/Linxiushen/sub2api/tree/efe9aab1e4ec89a42ba45e8dac20e882c5409a6a)，`efe9aab1e4ec89a42ba45e8dac20e882c5409a6a`，上游 [Wei-Shaw/sub2api](https://github.com/Wei-Shaw/sub2api) | 根 LICENSE 确认为 LGPL v3，GitHub LGPL-3.0 | 独立 API 网关，工作台接数据面 API key；保留管理面与数据面区分 | 不把管理 JWT 当网关 key；不把 Go/Vue 管理站直接粘进当前应用 |
| [Linxiushen/cc-switch](https://github.com/Linxiushen/cc-switch/tree/06082e189d65e6d6dbadc35dacdac1ce6c79d89a)，`06082e189d65e6d6dbadc35dacdac1ce6c79d89a`，上游 [farion1231/cc-switch](https://github.com/farion1231/cc-switch) | 根 LICENSE：MIT，Jason Young | 本地 15721 代理、无密钥 provider/MCP/Skill 模板、用户发起的桌面入口 | 不作为 iframe Web 应用；不静默接管全部 CLI 配置 |
| [Linxiushen/CodexPlusPlus](https://github.com/Linxiushen/CodexPlusPlus/tree/cd6f0e41bfd9793603c16f2fd3bdc1f0530dd925)，`cd6f0e41bfd9793603c16f2fd3bdc1f0530dd925`，上游 [BigPizzaV3/CodexPlusPlus](https://github.com/BigPizzaV3/CodexPlusPlus) | 根 LICENSE AGPL v3；Cargo workspace 明确 `AGPL-3.0-only` | 独立 Tauri / Rust 桌面管理器，外部工具入口 | 不当成官方 Codex 可嵌入 UI；不把 AGPL 源码直接按主仓 MIT 重发 |

Magpie 的在线上游在调研当天仍在更新，上表为本地已审核快照，**不声称它等于上游最新提交**。实施时不要无审查跟随 main。

### 已核实的数据面接口

[Magpie reference](https://github.com/yetone/magpie/blob/c0d4f17a343c957a6e89aa365571f49fcb8237a4/docs/reference.md)与 README：兼容 Chat Completions / Responses / Anthropic Messages / Gemini；`/v1/models` 是 OpenAI 目录，`/v1/codex/models` 是不同的 Codex catalog shape；使用摘要 `/v1/magpie/usage`；MCP router 开启后才有 `/mcp/magpie/hub`。Loopback 的宽松 token 行为不是远端鉴权保证；桥接/Docker/WSL NAT 等远端流量要使用启用的 gateway key。

[Sub2API gateway.go](https://github.com/Linxiushen/sub2api/blob/efe9aab1e4ec89a42ba45e8dac20e882c5409a6a/backend/internal/server/routes/gateway.go)：存在 `/v1/models`、`messages`、`messages/count_tokens`、`responses`、`chat/completions`、`embeddings`、图像与异步任务等路由；[common.go](https://github.com/Linxiushen/sub2api/blob/efe9aab1e4ec89a42ba45e8dac20e882c5409a6a/backend/internal/server/routes/common.go) 提供 `/health`。路由存在不能证明给定连接支持每个模态或模型；必须实际发现/测试能力。

[CC Switch proxy](https://github.com/Linxiushen/cc-switch/blob/06082e189d65e6d6dbadc35dacdac1ce6c79d89a/docs/user-manual/en/4-proxy/4.1-service.md)：Codex base 为 `http://127.0.0.1:15721/v1`。[deeplink](https://github.com/Linxiushen/cc-switch/blob/06082e189d65e6d6dbadc35dacdac1ce6c79d89a/docs/user-manual/en/5-faq/5.3-deeplink.md) 包含 `ccswitch://v1/import?resource=...`，resource 支持 provider / prompt / mcp / skill。分享链接和下载模板省略真实 key；不沿用文档中带 key 的演示 URL 作为实际产品链接。

**具体选择**：工作台原生连接页持久化 provider、base URL、模型映射、server-side secret 引用、能力与最近测试；一个任务明确选中一个生效的数据面连接。CC Switch / Codex++ 是可选本地管理工具，不再同时控制同一套 CLI 文件。模型网关不负责替代工作台的任务持久化。

## 用户公开仓库：哪些可以拼装

| 模块 / 源码快照 | 许可证 | 可直接继承的价值 | 实施选择与限制 |
| --- | --- | --- | --- |
| [ChatGraph](https://github.com/Linxiushen/chatgraph/tree/0fbf0ce98ac474cf13442b2c7dff49610e5423c2)，`0fbf0ce98ac474cf13442b2c7dff49610e5423c2` | MIT；保留上游 Archify 与字体通知 | 对话原文、可编辑图谱、溯源、版本与导出 | 优先独立服务，标准化会话输入；不能共享单拥有者数据目录给多个工作台租户 |
| [EvoAgent OS](https://github.com/Linxiushen/evoagent-os/tree/9a2b29a4adfc2e9211a3085895c5ffb62f9b93da)，`9a2b29a4adfc2e9211a3085895c5ffb62f9b93da` | Apache-2.0；HarnessLab 保持 MIT | durable runs、DAG、预算、审批、签名 Skill、event ledger 和 SDK | 接契约与 API，作为长任务候选；README 明确 v0.1 development preview，无已建立多节点生产 SLO/企业身份联邦 |
| [HarnessLab](https://github.com/Linxiushen/harnesslab/tree/ef9eab8142c3739ee6fa8200e00d820dd34a0d77)，`ef9eab8142c3739ee6fa8200e00d820dd34a0d77` | MIT | 执行轨迹、回放、diff、回归 gate | 优先采用 trace contract，用真实工具/审批轨迹验证运行时 |
| [FlowGram](https://github.com/Linxiushen/flowgram.ai/tree/ba1a9630f80263a196d31993cd85fd1c873d9ddd)，`ba1a9630f80263a196d31993cd85fd1c873d9ddd`；上游 ByteDance | MIT | 自由/固定画布、节点表单、变量、材料与运行时框架 | 作为原生工作流编辑基础；需自有身份、保存、版本和执行适配，不能把示例当完整平台 |
| [ContextForge](https://github.com/Linxiushen/mcp-context-forge/tree/7c042d2147d90fa4bcc72c0cf7d6032a6bf0d7bc)，`7c042d2147d90fa4bcc72c0cf7d6032a6bf0d7bc`；上游 IBM | Apache-2.0 | MCP/A2A/REST/gRPC 注册、治理与观察 | 团队规模后可选独立 MCP 网关；虚拟服务器 `/servers/{uuid}/mcp`，不要默认把裸根 URL 当 MCP endpoint |
| [LiteLLM](https://github.com/Linxiushen/litellm/tree/956d5177d1d915adc8084c142d9d2babad1ff7af)，`956d5177d1d915adc8084c142d9d2babad1ff7af`；上游 BerriAI | 根 LICENSE 为分区条款：enterprise/ 单独许可，其余 MIT；GitHub metadata 为 NOASSERTION | 多模型协议、路由、成本与可观察性 | 可选网关；不与 Magpie/Sub2API 不必要串联；不能写“整个仓库 MIT” |
| [Metis VOC](https://github.com/Linxiushen/metis-voc/tree/4c727260819c32d1caffaadb673126326cc9e9b0)，`4c727260819c32d1caffaadb673126326cc9e9b0` | 原创代码与合成样例 MIT；市场原文/API 按来源条款 | 选品、市场证据、VOC 和决策流程 | 跨境领域独立业务模块；来源数据和模型连接需实际配置 |
| [GenScape WebMCP Challenge](https://github.com/Linxiushen/genscape-webmcp-challenge/tree/4550ea7b3bebcb322e8e0a775a8ffe89aed3f0cd)，`4550ea7b3bebcb322e8e0a775a8ffe89aed3f0cd` | Apache-2.0 adapter/reference runtime，明确不含或重许可既有 GenScape | 六个类型化工具、取消、单次 run 连续性、人工问题恢复 | 复用工具 adapter 模式；reference app 是 fixture，不是实生成画布 |
| [Codex-X](https://github.com/Linxiushen/Codex-X/tree/73f0c4ca94d1fbca3d8c47570da43243291d8261)，`73f0c4ca94d1fbca3d8c47570da43243291d8261`；上游 yynxxxxx | MIT | Provider/MCP/Skill/TOML 桌面管理备选 | 与 CC Switch / Codex++ 选一个配置所有者，不重复接管 |

私有 GenScape/既有宿主的代码与产品许可保持独立；公开 WebMCP 适配器的 Apache-2.0 不能扩大成私有宿主的许可证。工作台可提供经配置的独立运行入口，不把私有代码放进公开源码归档。

### ChatGraph 可落地的一条业务路径

[契约](https://github.com/Linxiushen/chatgraph/blob/0fbf0ce98ac474cf13442b2c7dff49610e5423c2/chatgraph/CONTRACT.md)已读取：Node.js 20+，默认 4317；图谱 schemaVersion 2，保存以 `revision` 防并发覆盖，过期返回 409。

1. 工作台只导出用户选定会话的 `messages` 和来源，不导出账户凭据与隐藏内部状态。
2. `POST /api/import` 或 `/api/jobs` 生成图谱；`/api/import` **不保存**，任务 UUID 与相同输入保证幂等，重启中断不自动重新收费。
3. 用户检查后 `POST /api/graphs` 保存，再从 `/api/export` 导出 markdown / json / svg / html / pptx。

`demo`、`outline`、`ai` 是不同模式；outline 可以无模型生成大纲，不能将其标成真实 AI 分析。托管密码登录和可选 MCP OAuth 也不是同一个身份体系。

## 明确排除

- 自动把账号下全部 fork 的代码合并并以单一 MIT 发行；fork 所有权不覆盖上游许可。
- 将图形应用互相 iframe 后宣称拥有统一执行引擎；每个子应用的身份、任务、产物仍需真实桥接。
- 同时部署重复的网关重试链与多套 CLI 配置管理器，造成费用重复、状态冲突或难以追踪。
- 将 WorkBuddy/模型供应商非官方账号中转仓库当正式 SDK。
- 将 DSH developer preview、EvoAgent preview 或 fixture 成功当生产稳定性证明。
- 导出或发布用户本机 token、`.env`、私有仓库清单、登录数据库或 `auth.json`。

## 实施顺序

先交付原生项目/任务与能力目录、真实连接检测、MCP 只读链路、可版本化 Skills、执行事件和产物；再按一条完整路径接 Agent runtime；最后扩展原生工作流画布和长任务治理。每个模块的验收都保留真实失败、取消、超时、等待人类输入的状态。
