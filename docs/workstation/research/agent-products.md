# Agent 产品、协议与工作站取舍

取证时间：2026-11-04 15:08–15:24 +08:00。URL 已实际读取；仓库默认分支是会变化的资料，实施时应固定版本。以下为来源研究，未启动这些外部 Agent 运行时，也未产生模型调用费用。

## Kimi Code：当前运行时应选新仓库

| 项目 | 核实结果 |
| --- | --- |
| 旧仓库 | [MoonshotAI/kimi-cli](https://github.com/MoonshotAI/kimi-cli)，已 archived，描述明确为不再维护的 legacy Python CLI，Apache-2.0 |
| 当前仓库 | [MoonshotAI/kimi-code](https://github.com/MoonshotAI/kimi-code)，MIT，非 archived |
| 读取时提交 | `6974ac880d405d5565a2189925f3bef6daea6892` |
| 官方身份交叉验证 | [Kimi Code 官方概览](https://www.kimi.com/code/docs/)直接链接新 `kimi-code` 仓库 |
| 系统条件 | 当前 README 的源码开发要求为 Node.js ≥24.15.0 / pnpm 10.33.0；二进制使用不等于需要源码开发环境。Windows 首次运行要求 Git Bash |

新 README 明确列出 MCP 配置、Skill/插件、`coder` / `explore` / `plan` 子 Agent、hooks 和 ACP。用户可通过 Kimi Code OAuth 或 Moonshot 平台 API key 登录；这是运行时自己的授权，不应被工作台当成可转售的模型 API 凭据。

官方仓库文档的真实协议：

- [MCP](https://github.com/MoonshotAI/kimi-code/blob/6974ac880d405d5565a2189925f3bef6daea6892/docs/en/customization/mcp.md)：支持 stdio、HTTP、legacy SSE；用户级 `~/.kimi-code/mcp.json` 与项目级 `.kimi-code/mcp.json`，项目同名配置优先；HTTP/SSE 支持 bearer 环境变量和浏览器 OAuth。项目 stdio 配置会启动进程，工作区信任不可省略。
- [Skills](https://github.com/MoonshotAI/kimi-code/blob/6974ac880d405d5565a2189925f3bef6daea6892/docs/en/customization/skills.md)：目录式 `SKILL.md` 与简单平铺 `.md`；目录式必须有 `name` / `description`。扫描 `.kimi-code/skills`、通用 `.agents/skills`，不是任意外部目录都自动可信。
- [ACP](https://github.com/MoonshotAI/kimi-code/blob/6974ac880d405d5565a2189925f3bef6daea6892/docs/en/reference/kimi-acp.md)：`kimi acp` 经 stdin/stdout JSON-RPC 工作；可新建、加载、恢复、分叉、关闭会话，`session/prompt` 流式输出，`session/cancel` 取消，`session/request_permission` 接收权限请求；有 MCP 转发能力。当前不支持全部 providers / nes / document 扩展，音频 prompt capability 为 false。

**具体选择**：工作台通过服务端启动受控 `kimi acp` 进程，不在浏览器执行 CLI；把会话 ID、事件、计划、工具调用、审批和产物映射成自己的统一数据结构。首版只声明经实际测试的能力。不要把 MCP 客户端接入当作 ACP Agent 已接入。

**交互借鉴**：工具连接页显示服务状态与失败原因；Skill 显示来源、扫描目录和生效范围；一个任务中同时可见计划、工具轨迹、权限请求和产物；子 Agent 有独立状态而非虚构的“协作中”动画。

## WorkBuddy：产品参考与连接入口

用户的 “Work baddy” 最可能指腾讯 **WorkBuddy**，仍保留语音拼写可能存在歧义。已实际读取 [腾讯产品页](https://cloud.tencent.com/product/workbuddy)、[国内官网](https://www.workbuddy.cn)、[国际官网](https://www.workbuddy.ai)。腾讯产品页明确将其描述为全场景 AI 办公工作台，覆盖任务规划、工具调用、本地文件、专家、多 Agent 和项目共享。

已读取的官方功能文档：

- [MCP](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/MCP-Guide)：图形界面接入，用户级 `~/.workbuddy/mcp.json` / 项目级配置，显示连接成功/失败；文档给的是 WorkBuddy 作为 MCP **客户端**使用的配置，不是可被工作台调用的 WorkBuddy 服务端 API。
- [技能](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Skills-Market)：市场、已安装、上传、创建、启停与卸载；安装源/脚本/权限和第三方数据外发都需要可见。禁用不会自动清除已加载会话的能力，UI 需要区分生效时机。
- [项目](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Project)：项目组织指令、连接器、专家、技能和资料；任务是具体会话/工作空间，产物可归入资料库；连接器区分团队公共授权与成员个人授权；项目级配置可采用 `.codebuddy`。
- [默认权限与沙箱](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Permission-Modes)：权限作用域、完整路径、拦截原因和工作区信任可见；不能用一个含糊的“安全开关”替代实际执行边界。

**许可/可用性**：官网是在线产品，不代表其实现代码可复制。本轮没有找到允许在本工作台复制/重分发整个 WorkBuddy 的公开源代码、可嵌入 SDK 或相应许可。目录可提供官方入口；不得将第三方 WorkBuddy 账号中转项目称为腾讯官方 SDK，不使用账号代理来冒充正式模型授权。

**具体选择**：借鉴“项目共享能力 + 任务执行 + 产物验收”的结构，采用自己的原创界面与数据契约；当前不把 WorkBuddy 列为已接入的运行引擎。

## Codex：使用官方 app-server / SDK

此节仅以已打开的 OpenAI 官方文档支持产品行为，不用第三方 Codex 管理器推断 Codex 能力。读取时间为 2026-11-04；模型可用性仍取决于实际账号/工作区，不硬编码文档示例中的模型名。

| 官方来源 | 已核实事实 | 取舍 |
| --- | --- | --- |
| [Codex app-server](https://learn.chatgpt.com/docs/app-server.md) | 面向自有 rich client 的深度接入，包含鉴权、历史、审批、事件；JSON-RPC，默认 stdio JSONL；需要 `initialize` / `initialized` | 工作台服务端托管，浏览器接自有 API |
| [Codex SDK](https://learn.chatgpt.com/docs/codex-sdk.md) | 面向本地自动化、CI/工作流；TypeScript 需服务端 Node.js ≥18；Python SDK 控制本地 app-server | 按交互式工作台与后台 job 分开使用 |
| 同上 SDK 文档 | `codex mcp-server` 与独立 `codex-mcp-server` binary **已移除**，旧集成应改 app-server | 排除旧 MCP-server 教程作为新实现依据 |
| [MCP](https://learn.chatgpt.com/docs/extend/mcp.md) | MCP 用于连接工具/信息 | 不将模型网关、Agent 控制协议与 MCP 混成一个接口 |
| [构建 Skills](https://learn.chatgpt.com/docs/build-skills.md) | 可复用领域说明/流程的能力机制 | Skill 作为有来源和版本的任务能力，不能只是固定提示词按钮 |
| [子 Agent](https://learn.chatgpt.com/docs/agent-configuration/subagents.md) | 子 Agent 继承父任务权限、provider 和 MCP；自定义 Agent 指令不能另造只读沙箱 | 多 Agent 的隔离必须由宿主真实执行，而不是 UI 角色标签 |
| [开源组件](https://learn.chatgpt.com/docs/open-source.md) | app-server / CLI / SDK 与闭源界面组件有不同边界 | 不把官方桌面/IDE 界面当可复制资源；发行前按所选固定组件核对实际许可 |

app-server 文档当前仍将 TCP WebSocket 标为 **experimental and unsupported**；远端监听需要认证与 TLS，loopback 不是可公开的多租户 API。优先使用受控 stdio，按所选 CLI 版本生成 schema，再测试事件和审批，避免把最新在线文档结构强套给旧本机版本。

**具体选择**：原生线程列表、流式执行轨迹、审批卡片、可取消/恢复的任务、文件与 diff 产物。必要方法包括 `thread/start` / `thread/resume` / `thread/fork`、`turn/start` / `turn/steer` / `turn/interrupt`。必须将失败、取消和等待审批映射为真实状态。

## DeepSeek Harness：官方预览运行时，插件兼容必须独立核实

通过 npm 元数据追踪用户 ChatGraph / Archify 的社区适配，再核实 [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) 的 README 和 GitHub metadata：DeepSeek AI 开发、MIT、非 archived、默认分支 `master`，明确处于 **developer preview** 并警告兼容性破坏。

[npm 包元数据](https://registry.npmjs.org/@deepseek-ai%2fdsh)在读取时：`latest = 0.2.1-rc.5`，发布时间 `2026-10-29T14:15:23.355Z`；`alpha = 0.2.2-alpha.3`。元数据 repository 指向上述官方仓库 `apps/cli`。官方 [README](https://github.com/deepseek-ai/deepseek-harness/blob/master/README.md)采用 everything-is-a-plugin / Cordis 架构，Web UI 默认本地 `127.0.0.1:3080`。这些是可用入口证据，不代表本地已启动或生产稳定。

用户仓库 [ChatGraph 的上游说明](https://github.com/Linxiushen/chatgraph/blob/0fbf0ce98ac474cf13442b2c7dff49610e5423c2/chatgraph/UPSTREAM.md)明确：其分发保留 Archify 上游，基线 `72c750bb070d95171dbb2244e5b62b1b7da69c12` / `2.17.0-dev.1`。仓库根部的 [DeepSeek adapter](https://github.com/Linxiushen/chatgraph/blob/0fbf0ce98ac474cf13442b2c7dff49610e5423c2/integrations/deepseek-harness/README.md) 是 **Archify 社区 Skill bundle，不是 DeepSeek 官方插件**：

- 已发布 `@tt-a1i/archify-dsh@0.1.0` 只声明兼容 `@deepseek-ai/dsh@0.1.0-rc.6`，包含 Archify Skill 2.14.0。
- 源码里的 `0.2.0` 尚未发布；准备支持的是 `0.1.2-rc.1`，而非本轮 npm latest。
- 根仓库不是可直接安装的 DSH bundle；不能用 Git 根 URL 代替插件包。
- Shell 生成文件并不自动出现在 Web Produced Files；必须返回确切工作区路径并由自己的产物索引登记。

**具体选择**：将 DSH 列为实验运行时，固定版本后验证 MCP、Skill、SDK、取消/恢复、权限与产物桥接；Archify 是单独的社区技能候选，先做版本兼容测试，再谈启用。不要将 ChatGraph、Archify、DeepSeek Harness 视为同一个产品。

后续对固定快照 `8bd073392eef6f54e921a093b95076248eb08cbb` 的 SDK、协议和外部子 Agent 取证见 [外部运行时契约](integration-contracts.md)。其中 `session/prompt` 的 ACK 只是入队，protocol 没有按会话取消/关闭；DSH Codex/ACP adapter 都是新进程的一次任务，不能冒充统一多轮团队。该 master 快照为 `0.2.2-alpha.3`，与上述 npm latest 必须分开验证。

## 暂不声称已实现的能力

跨运行时共享会话、跨 Agent 自动继承订阅身份、一个 Skill 在所有宿主上完全等价、一个 MCP OAuth 可供所有租户使用、无限后台持续执行、全部工具调用无权限边界，都没有由本轮来源自动建立。每个连接需要自己的能力清单、鉴权作用域、版本和运行证据。
