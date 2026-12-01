# AI 工作站集成

本工作台通过统一任务入口、模型连接、GenScape 画布和应用适配器组成 AI 工作站。扩展中心展示经过核验的源项目及接入方式；源码存在、客户端安装、网关在线、模型可用是不同状态。

当前专业分工、任务技能、三种模型协议与远程 MCP 的使用及权限契约见 [Agent 工作站](./agent-platform.md)。外部项目的来源与版本取舍见 [研究索引](./research/README.md)；独立 Agent 运行时的协议研究不表示其已运行接入。

## GenScape Agent 画布

`/studio` 现在嵌入独立运行的真实 GenScape `/canvas`。原生编排画布保留在 `/studio/native`，原有存储键和项目内容不变。GenScape 源码独立保存在工作台仓库外，当前本地基线为 `cc9729eb4fdbb26f649475a7816021e35917374b`，另外带有可配置嵌入来源的本地适配。

首次启动需要有权限访问的 GenScape 源码、Node.js 24+ 与 pnpm 11.9.0。在 GenScape 仓库运行：

```powershell
npx --yes pnpm@11.9.0 --dir web install --frozen-lockfile
node scripts/setup-local.mjs --port 3033
```

在该仓库私有的 `web/.env.local` 中设置 `HOSTNAME=127.0.0.1`、`GENSCAPE_EMBED_ORIGINS=http://localhost:3000`，其余随机密钥和文件数据库配置保持安装器生成的值。环境文件与 `.data` 均不得提交。然后在工作台仓库运行：

```powershell
.\ops\workstation\start-genscape.ps1 -SourcePath '..\workstation-sources\GenScape'
```

脚本启动 GenScape 开发服务与托管 Worker，默认最多等 240 秒，可用 `-StartupTimeoutSeconds 360` 延长。收到 `/api/health/live` 的有效响应后返回 `Status=live` 和画布地址。若返回 `Status=starting`，进程仍在运行，可查看返回的日志和 `HealthUrl`，等服务完成冷启动。启动器提前退出时，脚本报错并给出日志位置。端口已占用时，脚本在启动前退出。首次访问 `http://localhost:3033/install` 按安装向导创建该实例管理员，安装令牌从私有环境文件读取。

主 Web 服务的 `GENSCAPE_BASE_URL` 默认 `http://localhost:3033`；如需覆盖，在 `apps/web/.env.local` 配置根 origin 并重启 Web。当前不支持子路径部署。`GET /api/genscape/status` 只检查固定服务的 `/api/health/live`，不接受浏览器指定目的地，不发送工作台 token，不把健康状态解释成模型可用。离线时可重试或进入原生画布。

编辑时短暂断线，可以继续停留在当前画布。工作台会在页面可见时自动检查连接。“检查连接”保留当前编辑器和输入。“重新加载画布”会重新打开编辑器，适用于服务恢复后编辑器仍无响应的情况。

GenScape 使用自己的登录、文件数据库和模型配置；它与工作台不是单点登录，也不会自动继承工作台网关。真实生成需在 GenScape 内配置渠道与默认文本模型。嵌入来源默认不放行，显式配置后 CSP 仅允许这些精确 origin，并移除冲突的 X-Frame-Options；CSRF 和账号鉴权保持启用。生产部署修改来源还需重建 GenScape。该本地适配不表示 BUSL 源码已获准并入 MIT 公开发行。验收范围见 [GenScape 接入验收](./genscape-verification.md)。

## 模型网关与 Agent

登录后默认进入 `/workstation`。在 `/connections` 选择供应商配方并添加具名连接，填写自己的 Base URL、协议、模型 ID 和可选 API Key；API Key 仅在服务端加密保存，接口只返回“已配置”的提示。当前支持 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 三种运行协议，可覆盖相应官方模型接口和 Sub2API、Magpie、CC Switch、LiteLLM 等已部署的兼容服务。Gemini 使用其 OpenAI 兼容入口；Gemini 原生协议不在当前 transport 范围。配方不会安装网关，也不保证某个模型属于用户的账户权限。

保存凭据前，为 API 配置稳定的 `MODEL_GATEWAY_MASTER_KEY`（也可使用现有 `BYOK_MASTER_KEY`），推荐随机 32 字节的 64 位十六进制；所有环境都不使用公开的固定加密密钥。生成命令：

```sh
node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
```

将生成值保存到私有环境配置或秘密管理器；不要提交到 Git。更换主密钥前需要迁移已加密凭据，否则旧连接将无法解密。

默认拒绝私网模型端点。部署者可在 API 环境中精确允许自有网关 origin，例如 `MODEL_GATEWAY_ALLOWED_ORIGINS=http://127.0.0.1:3425,http://127.0.0.1:15721`，不得包含 `/v1` 路径。URL/DNS 校验后固定连接地址，不跟随重定向；超时、取消和响应上限作用于模型列表、测试与聊天。容器里的 `127.0.0.1` 是 API 容器本身，访问宿主机需使用部署者选定的宿主机地址，并允许其精确 origin；浏览器不会修改部署白名单。

“发现模型”读取配置前缀下的模型清单接口，不代表生成通过；“生成测试”执行一个真实短请求，“工具调用测试”检查真实合法函数调用且不执行外部工具，两者均可能产生上游费用。列表接口不支持的网关可手动设置模型 ID。Agent 输入框选择连接与模型后，连接 ID 和模型会贯通到服务端工具循环；显式连接不可用会报告错误，绝不悄悄改用别家 key 或 mock。回放保留实际模型、连接和 token 用量；网关费用未提供可靠单价时标记未知，不沿用 Claude 的价格估算。

网关任务按所选分工与技能限制工具；需要确认的工具继续走审批。`spawn_subagent` / `multi_agent_panel` 在网关路径使用本轮选择的同一连接与模型，子任务只能继承并收窄父任务的工具权限，不能再次委派。专家评审按顺序调度，有委派数、模型调用数和步数上限，并保留失败或未完成状态。这是工作台内部的多 Agent 执行，不是外部 Codex、Kimi 或 DSH 进程接入。媒体和专业工具仍按各自服务配置执行。

取消会终止模型流、取消外部 MCP 请求并阻止新工具执行；已开始且不支持 AbortSignal 的工具可能继续完成副作用。没有选择连接时保持部署方设置的原有运行路径；专业分工与技能要求明确选择连接。`AGENT_RUNTIME=anthropic` 可在无全局 key 时解析租户 Anthropic BYOK。

同一 API 进程内，一条会话只接受一个运行中的任务。停止后会等待已开始的数据库写入结束再释放会话，避免新旧消息交错；取消的执行记录会正常收尾。重复的相同文字可以重试，不使用时间窗口静默吞掉请求。多副本部署仍需共享的会话锁；当前内存锁不提供跨进程互斥。网关发现或测试期间修改连接配置时，旧结果会丢弃并提示重新验证。

连接可以导出不含密钥的工作站 JSON 配置；它是工作站格式，不代表 CC Switch 原生导入格式。CC Switch 与 Codex++ 仍需在桌面单独安装使用；当前不会修改官方 Codex 文件或导入其认证状态。

## Agent、技能与 MCP

`/agents` 提供七种专业分工、七个可执行的内置技能及当前工具目录；`/skills` 保留完整技能库，预留项不作为可执行技能。任务中最多选择四个不同技能。多个技能与分工的内置工具授权取交集，不能通过提示词增加权限；外部 MCP 还需分工、所有所选技能和父任务范围共同允许。工具已注册或模型连接已保存，都不表示外部凭据已经有效。

`/settings/mcp-client` 管理租户远程工具服务，当前仅支持 Streamable HTTP。精选配方是连接说明；只有真实 `initialize` 与 `tools/list` 成功才显示“已连接”。配置修改、停用或调用连接失败后，工具会退出可用清单；配置修改后必须重新握手。DeepWiki、Microsoft Learn、OpenAI Docs 提供无需模型 key 的公开文档端点；Context7、GitHub、Firecrawl、Exa 等服务的鉴权和限额各自适用。

连接写操作要求租户 owner/admin。Authorization 凭据以工作台主密钥加密保存，不回传浏览器。每次外部工具调用仍需当前用户确认；远端的只读声明不代替授权。出站网络沿用模型网关的精确 origin 许可、DNS/IP 校验、禁止重定向、超时、取消与响应上限。当前不支持本机 stdio、浏览器 OAuth 连接、MCP 服务端采样或 human-input elicitation；这些能力不能由预设菜单推定已存在。

`source=deepseek` 的官方配方在工具工作流显式禁用 thinking，避免普通会话恢复丢失私有推理上下文导致上游拒绝。思考内容不会发送到前端或存入普通消息历史。经其他自定义代理使用同类模型时，需要代理端采用兼容模式或单独实现完整、安全的状态适配。细节与官方依据见 [外部运行时契约](./research/integration-contracts.md)。

## 会话与知识画布

1. 在工作台创建并完成一个 Agent 会话。
2. 打开 `/knowledge-graph`，选择自己的会话。
3. 点击“整理为图谱”，未连接外部服务时直接构建工作站原文画布；已连接时调用 ChatGraph 服务。默认原文整理不调用模型。
4. 在画布或节点列表选择节点，查看关联的完整原文。
5. 下载图谱 JSON。当前结果为预览，不会自动写入共享的 ChatGraph 图谱库。

即使没有 ChatGraph 服务，原文画布、“下载会话原文”和“导出图谱项目”也可使用。画布与项目导出由工作台按公开 `schemaVersion: 2` 契约构建，包含完整 messages、nodes、edges 和来源引用，未执行 AI 语义分析；导出的项目可以导入 ChatGraph 继续编辑。

AI 结构化只有在 ChatGraph 实际报告模型配置可用时才能选择。点击执行会使用上游模型并可能产生费用；本次验收没有执行付费模型调用。

## 本地启动 ChatGraph

需要 Node.js 20+。源码应放在主仓库外，例如与工作台并列的 `workstation-sources/chatgraph`。固定版本记录于 [`sources.lock.json`](../../ops/workstation/sources.lock.json)。

```powershell
git clone https://github.com/Linxiushen/chatgraph.git ..\workstation-sources\chatgraph
git -C ..\workstation-sources\chatgraph checkout 0fbf0ce98ac474cf13442b2c7dff49610e5423c2
.\ops\workstation\start-chatgraph.ps1 -SourcePath '..\workstation-sources\chatgraph'
```

启动脚本核对提交和已跟踪文件是否修改，仅启动 ChatGraph；不修改现有 CLI 配置、不读取 Codex 登录凭据、不自动安装其他项目。若端口已占用，它会报告并停止，不终止现有进程。源码调试也可直接在该源码目录运行 `node chatgraph/server.mjs`。锁文件另记录本次取得源码时的 LICENSE SHA-256；不同平台的 checkout 换行转换可能改变文件字节，该哈希不是安装器的跨平台校验依据。

在主工作台 API 的环境配置中设置以下字段，然后重启 API：

```dotenv
CHATGRAPH_BASE_URL=http://127.0.0.1:4317
CHATGRAPH_API_KEY=
```

`CHATGRAPH_BASE_URL` 只能是固定 HTTPS 根地址，或本机 HTTP 根地址；浏览器不能传入任意地址。适配器不跟随重定向，响应限制为 8 MiB，有请求超时，并只接受来自当前会话的来源消息。未配置时真实调用会明确显示未连接。

主 API 的 `CHATGRAPH_API_KEY` 仅用于部署者自行配置的反代 Bearer 鉴权；原生 ChatGraph 本机服务不需要。原生 ChatGraph hosted 模式是单拥有者 Cookie 密码登录，并没有同名 Bearer 管理 API，因此不能只填此 token 就接入其 hosted 登录。需要额外的受控认证代理；适配器不会自动获取、绕过或共享登录 Cookie。

要启用 AI，请单独配置 ChatGraph 自己的 `chatgraph/.env` 模型字段。该进程中的 `CHATGRAPH_API_KEY` 是模型供应商 key，与主 API 可选反代 token 含义不同，不要混填。

## 接口

所有接口位于主 API `/api/v1` 下，并需要工作台用户登录：

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| GET | `/workstation-apps/catalog` | 返回公开项目来源、协议、许可证、核验提交；不包含私有仓库 metadata 或凭据 |
| GET | `/workstation-apps/chatgraph/status` | 实际检查固定服务 `/api/health` 与 `/api/config`；白名单返回可达性、模型可用性与版本 |
| POST | `/workstation-apps/chatgraph/import` | `{conversationId,mode?:"outline"|"ai"}`；默认 outline；返回 `{graph,engine:"chatgraph",persisted:false,...}` |
| GET | `/workstation-apps/chatgraph/export/:conversationId` | 独立导出标准 messages/source JSON，无需 ChatGraph |
| GET | `/workstation-apps/chatgraph/project/:conversationId` | 独立导出原文 schema-v2 项目，无需 ChatGraph 或模型 |

模型连接、MCP 连接、能力目录、对话与技能运行的接口入口见 [Agent 工作站 API](./agent-platform.md#api-入口)。

只查询当前租户、当前用户拥有的会话；输出仅含用户和 Assistant 可见文字，排除工具参数、附件和隐藏推理字段。原文整理/项目导出最多 199 条文字消息；AI 路径最多 500 条。超出限制会要求拆分，不静默丢弃。

## 应用目录与后续拼装

| 来源 | 接入边界 | 地址 / 协议 | 状态 |
| --- | --- | --- | --- |
| [Magpie](https://github.com/yetone/magpie) | 独立模型网关 | 默认 3425；OpenAI Chat/Responses、Anthropic、Gemini、`/v1/models`、`/mcp/magpie/hub` | 来源已核验；实际运行和账号由部署者配置 |
| [Sub2API](https://github.com/Linxiushen/sub2api) | 独立模型网关 | 默认 8080；`/health`、`/v1/models`、Chat/Responses/Messages | 来源已核验；依赖其 PostgreSQL/Redis 与上游配置 |
| [CC Switch](https://github.com/Linxiushen/cc-switch) | 桌面客户端 + 可选代理 | 代理默认 15721；`ccswitch://v1/import` | 桌面端需单独安装，不是可嵌入的网页服务 |
| [Codex++](https://github.com/Linxiushen/CodexPlusPlus) | 桌面外部启动器 | Tauri/Rust、CDP、本地 Provider 管理 | 外部客户端；本工作台未修改官方 Codex 应用 |
| [ChatGraph](https://github.com/Linxiushen/chatgraph) | 会话 → 图谱真实适配器 | 默认 4317；HTTP v0.4.2 / schema-v2 | 本次已实际运行 outline 服务与验证导入 |
| [GenScape WebMCP](https://github.com/Linxiushen/genscape-webmcp-challenge) | 六个浏览器工具的 adapter/reference | WebMCP，演示默认 4173 | 源码不包含生产 Canvas 或真实生成引擎 |

可继续接入 [FlowGram](https://github.com/Linxiushen/flowgram.ai)（MIT，原生工作流画布）、[EvoAgent OS](https://github.com/Linxiushen/evoagent-os)（Apache-2.0，开发预览控制面）、[ContextForge](https://github.com/Linxiushen/mcp-context-forge)（Apache-2.0，MCP 网关），但当前目录不会宣称它们已安装或连通。多个本地配置切换器应避免同时接管同一 CLI 文件。

Codex 官方 app-server、当前 Kimi Code ACP 与 DeepSeek Harness SDK 已研究协议、权限及版本要求，但本次没有运行这些独立 Agent 引擎。腾讯 WorkBuddy 仅作为产品交互参考和外部入口，未发现授权复制整个产品的公开源码或嵌入 SDK。完整状态见 [交付边界](./research/delivery-boundaries.md)。

## 许可与私有产品

本次未把第三方大体积源码复制进工作台，也没有改变主仓库 MIT 许可证。每个外部项目仍按自己的许可证分发：Magpie/CC Switch/ChatGraph 为 MIT，Sub2API metadata 为 LGPL-3.0，Codex++ 为 AGPL-3.0-only，公开 WebMCP adapter 为 Apache-2.0。以固定提交中的 LICENSE 和 NOTICE 原文为准。

用户的 GenScape/VOZEB-PRO 创作画布具有 BUSL-1.1 许可边界。已核实上游 License 的 Additional Use Grant 允许本地开发测试等限定用途，企业生产、商业 SaaS 和付费平台集成需商业授权。私有仓库可访问不等于可以改为 MIT 发布；本次没有把其源码混入公开项目。公开 GenScape WebMCP 仓库只许可新增 adapter、fixture runtime 和文档，不重新许可宿主产品。

## 验证与限制

最新结果见 [2026-11-04 最终验收记录](./verification-2026-11-04.md)：API 1,063 项测试通过，两端生产构建通过；五个真实 MCP 服务发现 16 个工具并完成只读调用。审批 UI 使用真实数据库 fixture 验收，尚未验证真实模型推理或模型与 MCP 完整循环。

以下是 **2026-11-03 的历史验证基线**，不替代新增协议、能力与 MCP 的本次验收：API 完整测试 69 个文件、861 项通过；API / Web TypeScript 与两端生产构建通过，Web 生成 79 个静态页面。真实本地 PostgreSQL 验收覆盖连接管理、租户隔离、指定网关失败不回退、错误持久化后的立即重试、离线画布项目导出及跨租户拒绝访问；验收创建的连接和会话均已删除。另有专门回归覆盖准备阶段取消、执行记录创建期间取消、回复保存时断开、同租户其他用户不可读取/分支会话，以及网关测试期间配置变更不被旧结果覆盖。

新增适配器单测覆盖所有权查询、只导出可见文字、固定目的地与重定向策略、状态不泄露凭据、拒绝外来来源、199 条限制、未配置模型时不执行 AI、离线 schema-v2 项目导出。实际本地 ChatGraph outline 调用返回 schemaVersion 2、2 条原文、3 个节点和 2 条关系。

验收分别检查了独立 ChatGraph 服务、主 API 的权限/离线导出，以及图谱页面的桌面和移动布局。当前主 API 未配置 `CHATGRAPH_BASE_URL`，因此尚未完成主 API 到运行中 ChatGraph 的真实联通验收；部署者按上面的步骤配置后，需用自己的会话再完成一次在线整理。可重复执行 `node ops/workstation/verify-knowledge-graph.mjs` 检查在线/离线画布布局和来源映射：在线场景使用真实的本地 ChatGraph outline 服务；离线项目使用生产契约生成器，验证无外部 import、AI 禁用、会话定位和移动端无溢出。主工作台的登录和会话响应均为可视化测试数据，不代表完整登录链路测试，也不调用付费模型。只验证无需外部服务的路径可加 `--offline-only`。

当前图谱预览不具备工作台内的多用户持久化图谱库、跨进程任务去重或原生图谱编辑。运行中同一拥有者/会话/模式的重复请求会合并；AI 超时可能已产生上游成本，系统不会自动重试。生产部署还需按目标拓扑实现相应持久化、鉴权代理和付费任务幂等边界。
