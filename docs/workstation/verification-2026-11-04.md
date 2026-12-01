# AI 工作站验收记录 · 2026-11-04

本记录汇总本次工作站交付的最终检查结果。时间采用 UTC；北京时间为 UTC+08:00。它补充 [Agent 工作站契约](./agent-platform.md) 与 [集成说明](./README.md)，不将连接模板、协议 fixture 或审批按钮测试解释为真实模型任务成功。

## 测试与构建

| 检查 | 结果 |
| --- | --- |
| API 完整测试 | 最终回归 80 个文件通过、1 个跳过；1,078 项测试通过、6 项跳过（09:01 UTC） |
| API 生产构建 | 通过 |
| Web 生产构建 | 通过 |
| 本地依赖服务 | Docker 中断后已恢复，后续真实数据库与 API 验收完成 |

自动化检查覆盖模型协议、流式响应、授权与委派、审批状态、租户隔离、附件来源与下载限制、MCP 协议及工具参数校验等路径。通过数包含自动化 fixture，不能单独证明外部模型或服务账户可用。

三个 smoke 脚本的语法检查通过；另以本地临时响应验证畸形 JSON、畸形 SSE 和无效 URL 的七个错误场景，stdout / stderr 均不包含响应正文或测试凭据标记，未调用生产 API、模型或远程工具。

最终审查补修了 `skillKeys: null` 导致 500、非数组被 DTO 隐式转换绕过校验的问题；无效技能输入现在明确返回 400，并纳入最终回归。API 在修复后重新生产构建并重启。

重启后以真实登录再次提交 `null`、对象、含 `null` 元素和重复技能四类无效请求，四项均返回 HTTP 400；没有启动模型任务。

## 真实 MCP 与能力目录

当前验收租户持久化了五个已连接 MCP 服务，真实握手与工具发现共获得 16 个工具：

| 服务 | 发现工具数 |
| --- | --- |
| DeepWiki | 3 |
| Microsoft Learn | 3 |
| OpenAI Docs | 5 |
| Exa | 2 |
| Firecrawl | 3 |

`2026-11-04T08:43:43Z`，`smoke-mcp-tools.mjs --include-keyless-search` 经产品服务路径执行五次真实公开只读工具调用，结果为 **5/5 成功**。检查包含租户、连接、工具名称和输入校验，没有调用工作台模型。匿名端点的额度、工具清单与可用性由上游决定，本次成功不代表持续可用或无限额。

`2026-11-04T08:46:12Z`，真实能力 smoke 返回：7 个专业分工、7 个 active 技能、20 个 reserved 技能、117 个注册工具、13 个模型供应商配方、3 种模型协议。注册和配方数量不代表对应服务均已配置或已执行。

## 页面与真实审批记录

浏览器验收覆盖 1440px 桌面与 390px 移动视口：页面无横向溢出；技能搜索、预留技能显示切换、缺少模型时的校验、MCP 编辑表单和模型连接模板均完成检查。

390px 下打开 `/chat?profile=research` 后正确选中研究分析师；选择四个技能后其余三个禁用，页面 `scrollWidth` 为 390。1440px 下 `/studio` 显示独立 GenScape 服务在线，嵌入页显示一个已有画布、两个节点和一条关系。通过页面实际调用只读 WebMCP 工具 `genscape_list_canvas_projects` 返回一个项目，`genscape_list_skills` 返回 27 个创作技能；这些属于独立 GenScape 应用，不计入主工作台七个 active 技能。本次没有发起生成。

`2026-11-04T08:51:54Z`，通过真实本地 PostgreSQL 审批记录与现有页面完成三个场景：

| 页面操作 | 数据库最终状态 |
| --- | --- |
| 允许 | `approved` |
| 拒绝 | `rejected` |
| 等待截止时间 | `expired` |

该验收使用 `smoke-approvals-ui.mjs` 创建的专用 fixture，三个审批记录及一个临时会话均已自动清理。其验收标志必须保持为：

```json
{
  "syntheticFixture": true,
  "agentLoopVerified": false,
  "realInference": false,
  "toolExecution": false
}
```

这证明真实审批接口、数据库状态与页面交互可协同工作；点击允许后没有执行工具，也没有继续模型任务。公开 MCP 的实际只读调用与审批 UI 分开验收。

## 尚未验证的边界

- 当前未配置模型 key，未验收真实模型推理、真实多专家推理或模型与 MCP 的完整工具循环。`smoke-agent-loop.mjs` 本次未运行。
- 自动审批审查拒绝了临时扩大网络 origin 白名单的操作。默认网络策略保持原状；本次采用自动化协议 fixture、真实公开只读 MCP 和真实数据库审批 UI 分别验证，没有通过修改网络策略串接端到端模型循环。
- Codex app-server、Kimi Code ACP 与 DeepSeek Harness 独立运行时未嵌入或运行；模型配方与内部多 Agent 不代表这些产品已接入。
- GenScape 与 ChatGraph 保留自己的模型、登录、部署与许可边界；各自此前验收见 [GenScape](./genscape-verification.md) 和 [知识画布说明](./README.md#会话与知识画布)，不以本报告扩大其验收范围。
- 当前 `/knowledge-graph` 显示知识服务尚未连接，AI 结构化禁用；原文离线整理入口存在，但当前无会话，未在该页面执行整理。主 API 至 ChatGraph 的真实在线联通仍需独立部署配置并验收；此前独立 outline 服务的成功不等同于主 API 已连通。
- 多副本共享会话锁、生产部署拓扑、各上游凭据及费用等仍需部署者按实际环境验收。测试通过不表示所有环境不存在工程问题。
- 当前运行与 SSE 页面连接绑定，刷新或离开任务页会取消该次运行及待审批；恢复审批记录不代表任务断点续跑。完成前取消的部分正文仅保留在当前页面，不写入消息历史；需要后台持续执行时应另行接入持久化任务运行器。

## 复跑入口

以下命令从仓库根目录运行，凭据只通过私有环境或秘密管理器提供，不写入命令或文档。能力检查登录需要 `WORKSTATION_SMOKE_EMAIL` 与 `WORKSTATION_SMOKE_PASSWORD`；审批 fixture 还需要 `DATABASE_URL`，也可通过 `WORKSTATION_SMOKE_ENV_FILE` 指定已有私有配置文件。

```sh
node ops/workstation/smoke-capabilities.mjs
node --env-file=apps/api/.env ops/workstation/smoke-mcp-tools.mjs --include-keyless-search
node ops/workstation/smoke-approvals-ui.mjs
```

首个命令不带登录凭据时仅检查本地健康。若需重新创建或握手公开连接，可为能力脚本显式添加 `--provision-public-mcp --include-keyless-search`；该选项会写入当前租户连接。MCP 调用脚本需要既有连接；审批脚本会创建临时数据库记录，输入 `finish`、按 Ctrl+C 或达到十分钟截止时间后清理。上述脚本均不代替真实模型任务验收。
