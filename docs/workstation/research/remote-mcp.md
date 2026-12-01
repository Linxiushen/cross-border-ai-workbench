# 可真实连接的远程文档 MCP

官方资料读取：2026-11-04 15:19–15:28 +08:00。只读取文档、公开仓库与许可证；本文件不把 HTTP 页面能打开等同于 MCP 工具调用成功。运行验证由工作台另行记录 `initialize`、`tools/list` 与只读调用结果。

## 首批推荐

| 服务 | 官方端点 | 鉴权和收费证据 | 许可边界 | 推荐状态 |
| --- | --- | --- | --- | --- |
| DeepWiki | `https://mcp.deepwiki.com/mcp` | 官方明确 free、remote、no-authentication-required，范围为公开仓库 | 本轮官方文档未提供可重分发整个托管服务的源代码许可；公开仓库原文仍按各自许可 | 优先进行无 key 只读验证 |
| OpenAI Docs | `https://developers.openai.com/mcp` | 官方 public 文档服务器；所有配置示例均无 key；文档只读，不代调用 OpenAI 模型 API | 文档服务不等于模型 API/订阅授权；本轮页面没有授予服务实现的重分发许可 | 优先进行无 key 只读验证 |
| Microsoft Learn | `https://learn.microsoft.com/api/mcp` | 官方明确 no auth、no charge、publicly available | 仓库文档 CC-BY-4.0，代码另见 MIT `LICENSE-CODE`；托管服务按 Microsoft Learn Terms of Use，返回材料按具体来源条款 | 优先进行无 key 只读验证 |
| Context7 | `https://mcp.context7.com/mcp` | README 为 API Key Recommended，免费 key 提高限额；不能从此推断匿名无限额 | 开源仓库 MIT；托管服务配额与私有库权限单独计算 | 匿名 smoke 成功后才标可用，保留可选 key |

“无需模型 key”只说明这些文档工具不需要用户配置大模型凭据。后续让模型阅读结果并执行任务，仍受所选模型的权限、用量和费用约束。

## 本次真实握手记录

以下保留首批三个文档服务的阶段记录。后续加入 Exa 与 Firecrawl，最终为五个已连接服务、16 个发现工具，真实只读调用 5/5 成功；时间及验证边界见 [2026-11-04 最终验收](../verification-2026-11-04.md#真实-mcp-与能力目录)。

主执行者通过工作台真实登录、API 与本地 PostgreSQL 于 `2026-11-04T07:41:48.676Z`（15:41:48 +08:00）为当前租户持久化三个 enabled/connected 连接：DeepWiki 发现 3 个工具、Microsoft Learn 3 个、OpenAI Docs 5 个，总计 11 个。initialize / tools/list 均请求真实公网端点，不需要模型 API key。

随后主执行者于 `2026-11-04T07:50:04.038Z` 使用 `ops/workstation/smoke-mcp-tools.mjs` 经产品 `McpClientService` 的租户、连接、工具和输入校验路径，完成以下真实只读 tools/call：

| 服务 | 实际工具与公开输入 | 结果 |
| --- | --- | --- |
| DeepWiki | `read_wiki_structure`；`repoName=modelcontextprotocol/typescript-sdk` | 成功，1,714 字符 |
| Microsoft Learn | `microsoft_docs_search`；`query=Azure Model Context Protocol` | 成功，21,517 字符 |
| OpenAI Docs | `search_openai_docs`；`query=Responses API tools`、`limit=2` | 成功，1,999 字符 |

以上没有调用工作台模型，不消耗用户模型 token。管理 smoke 直接使用受控 service 路径，不替代 Agent 的审批 UI、拒绝、取消和真实模型工具选择验收。结果只证明检测时刻与上述公开输入成功，不构成 SLA。Context7 仍是待匿名实测或由用户配置 key 的候选，不计入这三个连接。

## DeepWiki

已读取 [官方 DeepWiki MCP 文档](https://docs.devin.ai/work-with-devin/deepwiki-mcp)。其明确给出 Streamable HTTP `/mcp`，推荐新客户端使用；`/sse` 是正淘汰的 legacy SSE。

文档列出 `read_wiki_structure`、`read_wiki_contents`、`ask_question`，范围为公开 GitHub 仓库。私人仓库对应另一个 Devin 产品与授权，不能把公共 DeepWiki 连接标成已能访问用户私有仓库。

**限额**：本轮官方页面未公开具体每分钟/每日额度或服务等级承诺。免费不等于无限制。运行时处理超时、429 和服务失败，避免自动重放昂贵或耗时查询。工具名称仅为本次资料记录，实际依 `tools/list` 发现。

**建议 smoke**：先发现工具，再选只读工具读取一个公开仓库（例如 `facebook/react`）的目录结构；不发送本地私有源码和用户仓库凭据。`ask_question` 是服务端生成检索回答，可用性和结果需要另行核实。

## OpenAI Docs

已完整读取 [OpenAI 官方 Docs MCP](https://developers.openai.com/learn/docs-mcp.md)。来源明确：

- 文档覆盖 `developers.openai.com`、`platform.openai.com`、`learn.chatgpt.com`。
- Streamable HTTP：`https://developers.openai.com/mcp`。
- 提供只读 search 与 page content。
- Documentation-only，**不会代表用户调用 OpenAI API**。
- Codex / VS Code / Cursor / Claude Code 示例不要求填 token。

**限额/许可**：该页面未承诺具体匿名请求配额、无限额、SLA 或服务端源码许可证。本工作台只注册连接、保留结果来源和原 URL，不把 OpenAI 的文档服务说成自己的模型能力，也不把官方 Skill 的许可扩展到服务实现或全部文档内容。

**建议 smoke**：先发现工具，再查询 “Codex app-server initialize”，并读取实际返回的官方页面。记录 `serverInfo`、协商协议、工具定义摘要和只读返回，不硬编码未知工具参数。

直接对 `/mcp` 发普通网页 GET 曾返回 405；这只说明请求方法不对，不能据此判服务离线。

## Microsoft Learn

已读取 [官方概览](https://learn.microsoft.com/en-us/training/support/mcp)、[开发者说明](https://learn.microsoft.com/en-us/training/support/mcp-developer-reference)、[最佳实践](https://learn.microsoft.com/en-us/training/support/mcp-best-practices) 和 [官方仓库](https://github.com/MicrosoftDocs/mcp)。官方短链 `https://aka.ms/learnmcpdocs/repo` 真实重定向到该仓库，非社区镜像。

仓库快照：`f0a9478a954c9b3a7c6525a5183466902ca60731`。已读 [LICENSE](https://github.com/MicrosoftDocs/mcp/blob/f0a9478a954c9b3a7c6525a5183466902ca60731/LICENSE)（CC-BY-4.0）和 [LICENSE-CODE](https://github.com/MicrosoftDocs/mcp/blob/f0a9478a954c9b3a7c6525a5183466902ca60731/LICENSE-CODE)（MIT）。这些是仓库材料/代码许可；服务按其概览链接的 [Microsoft Learn 使用条款](https://learn.microsoft.com/en-us/legal/termsofuse)，具体返回文档的显式许可优先，不可直接把整个 Learn 内容统一写成 MIT。

官方明确无 API key、无登录、免费，返回公开文档，不包含用户 profile 和培训进度。当前文档列出 `microsoft_docs_search`、`microsoft_docs_fetch`、`microsoft_code_sample_search`，同时明确要求每次连接动态发现；定义会变更。

**调用要求**：通过 MCP 协议使用，不当成稳定静态 REST 路由；连接后 `tools/list`，工具/参数不符的 400/404 触发发现刷新，响应 `listChanged`。本轮未找到具体速率数字，不能宣传无限容量。

**建议 smoke**：发现工具后搜索一个公开 Azure/.NET 文档主题，再读取返回官方 URL。`maxTokenBudget` 是文档列明的实验搜索结果预算，不等于吞吐限额或所有 fetch 的大小上限；首版不依赖实验参数。

## Context7

已读取 [官方仓库 README](https://github.com/upstash/context7)、[当前价格说明](https://context7.com/docs/plans-pricing)、[官方 troubleshooting 源码](https://github.com/upstash/context7/blob/ac91d14f5e33e2f5cbae8705ffad2978ecd6f503/docs/resources/troubleshooting.mdx)。仓库快照：`ac91d14f5e33e2f5cbae8705ffad2978ecd6f503`，MIT。

当前 README 推荐免费 key以获得更高限额，手动远端示例采用 `Authorization: Bearer YOUR_API_KEY`。本轮不创建账户或申请 key。

当前价格页对 **免费账户 + key** 给出的额度：每月 1,000 API calls，MCP、CLI、Search API 和 REST API 共用；免费额度耗尽后按页面说明每日有 20 次 bonus，未使用额度不是无限滚存。付费计划可能产生超额费用，本轮没有选择或启用付费计划。

这些数字**不是匿名额度**。官方 README 的“recommended”与排障中“加 key 提高 rate limits”支持匿名路径可能存在，但实际匿名工具调用是否成功必须由真实 smoke 判定；即使成功，也只记录该时刻成功，不能推断保证可用或无配额。

**建议 smoke**：发现工具后解析一个公开库（例如 Next.js），再通过发现的 schema 请求公开文档。遇到鉴权/限额就显示“需要配置免费 key / 已限流”，不循环重试，不自动升级付费。

## 工作台落地约束

- 这些是能力目录中的连接模板，保存到租户的连接记录与模板本身不同。模板存在不代表该租户已连接。
- 连接状态以最近真实协议探测为准，并带检测时间；保留“未检测 / 已连接 / 需要凭据 / 限流 / 不可达 / 已禁用”差别。
- 工具定义、schema 和只读注解来自运行时发现；注解不能代替工作台自己的权限与租户校验。
- 保存凭据只在服务端；测试输出、URL、日志和 screenshot 不包含 bearer token。
- 初始化和列表成功只证明协议连通；至少一项只读工具请求成功后才声明实际工具可用。
