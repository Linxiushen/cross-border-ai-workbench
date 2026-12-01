# AI 工作站：研究索引与选型结论

调研日期：2026-11-04（Asia/Shanghai）。本轮通过 GitHub REST / CLI、官方文档 HTTP 读取进行研究；未执行第三方安装脚本，未安装 Agent，未读取或复制订阅凭据。本目录是产品和工程选型依据，不代表其中的产品已经在工作台完成运行接入。

## 先采用的边界

工作台统一管理项目、任务、模型连接、MCP、Skills、执行记录与产物。模型网关、Agent 运行时、画布和桌面管理器各自通过明确适配层接入，不能把“可打开链接”写成“已完成执行集成”。

| 类别 | 选型 | 接入方式 | 当前限制 |
| --- | --- | --- | --- |
| 模型数据面 | Magpie / Sub2API，按连接任选其一 | 服务端统一适配兼容 API、模型发现和真实连接测试 | 模型路由存在不代表账户有权限或余额；避免多层网关重复重试 |
| MCP | 工作台受控客户端；需要治理时再选 ContextForge | 远程 Streamable HTTP；本地 stdio 由受控进程桥处理 | 模型 API、MCP、Agent 会话协议是不同接口 |
| Codex Agent | 官方 app-server | 服务端托管 stdio JSON-RPC，会话、审批和事件映射到工作台 | 当前官方文档已移除旧 `codex mcp-server`；WebSocket 仍为 experimental / unsupported |
| Kimi Agent | 当前 `MoonshotAI/kimi-code` | 独立 CLI + `kimi acp`，通过服务端 ACP 桥接 | `MoonshotAI/kimi-cli` 已归档；不能继续以旧 Python 路径设计新集成 |
| DeepSeek Agent | `deepseek-ai/deepseek-harness` | 独立、固定版本的预览运行时，后续验证 SDK / 插件边界 | Developer preview，官方明确会破坏兼容；不能假定旧 Archify 插件兼容当前版本 |
| WorkBuddy | 腾讯 WorkBuddy | 参考项目/任务/技能/产物交互，提供清楚标注的外部入口 | 未发现允许复制/嵌入整个产品的公开源码和许可；不是当前已集成运行时 |
| 知识画布 | ChatGraph | 独立 HTTP 服务，将会话转标准输入后导入与保存 | 单拥有者模式不是多租户；必须隔离不同工作台用户 |
| 工作流画布 | FlowGram | 原生前端框架 + 自有持久化/执行契约 | 画布不是运行时，必须补鉴权、保存、版本和执行语义 |
| 创作画布 | GenScape | 单独运行并经允许嵌入，保留原许可边界 | 不将私有 BUSL 源码放入主仓库 MIT 发行包 |
| 长任务治理 | EvoAgent OS / HarnessLab | 先采用任务/审批/产物/轨迹契约，再逐步接服务 | 开发预览不等于生产 SLO |
| 桌面配置 | CC Switch | 无密钥配置模板、已授权的本地代理、外部工具入口 | 不静默改写用户 CLI 配置，不复制 `auth.json` |
| 桌面增强 | CodexPlusPlus | 独立外部管理器入口 | AGPL-3.0；不是可嵌入网页的官方 Codex UI |

## 研究文件

- [Agent 产品与协议](agent-products.md)：Kimi、WorkBuddy、Codex、DeepSeek Harness 的身份、当前版本、协议和产品设计启发。
- [可复用模块](reusable-modules.md)：公开仓库的来源、许可证、可复用边界及明确排除项。
- [远程文档 MCP](remote-mcp.md)：可实际验证的远程文档 MCP 官方来源、凭据要求、服务条款和限额。
- [外部运行时契约](integration-contracts.md)：DSH 版本、进程/会话/审批/取消边界，Codex/Kimi 宿主要求，以及 DeepSeek thinking 工具历史兼容性。
- [交付边界](delivery-boundaries.md)：本次已适配、真实握手证据、待凭据与尚未实现的能力，避免把研究条目当成运行结果。

## 证据分级

1. **源码/官方文档已核实**：来源、接口或能力确实存在。
2. **已实现**：主仓库代码已经适配该协议。
3. **运行已验证**：本地服务或外部端点已完成真实请求，记录环境、时间和结果。
4. **待连接/未验证**：缺运行时、凭据、授权、版本兼容或真实请求证据。

UI 与发布说明必须保留这些区别；不能用 fixture、预设菜单、链接或未配置模型的演示作为真实执行成功的证据。
