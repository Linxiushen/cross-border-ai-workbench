# LinkFox 与飞书妙搭：可借鉴设计与接入方案

调研日期：2026-11-06。这里按跨境电商产品 LinkFox 理解“likfox”。浏览器实际查看了 LinkFox 未登录首页、官方操作/API 文档、妙搭当前首页与 Plan/Build 菜单、官方公开帮助和介绍；未创建竞品任务、运行收费模型、安装第三方 Skill 或发布应用。登录后编辑器内部、生成质量、速度与服务等级均未做实测。

## 判断

可以借鉴成熟的业务流程、信息结构和交互方式。当前最合适的组合是：LinkFox 的电商生产流程 + 妙搭的方案、预览、调试与发布体验 + 我们已有的多模型、MCP、审批与自托管运行能力。

“直接复用”有三种不同路径：

| 路径 | 可行方式 | 边界 |
| --- | --- | --- |
| 借鉴产品设计 | 独立实现任务入口、商品上下文、结果预览、版本比较和模板复用 | 不复制品牌、文案素材、图标资产或非公开源码 |
| 接入官方能力 | LinkFox 官方图像/视频 API、可供第三方 Agent 使用的 Skill；妙搭已发布应用自己的 API/Webhook | 需要对应账号、权限、套餐与接口契约；不是免费本地能力 |
| 复用代码 | 只对明确提供源码和许可证的组件核验版本后集成 | Skill 可下载不等于整个产品开源；本次未找到两家完整产品可直接并入本仓库的官方开源许可证 |

## LinkFox：优先学业务对象与可重复生产

当前公开首页把入口集中为“业务 Agent / 图片 / 视频”，技能按业务场景分类。输入框可引用附件、技能和提示词，避免用户先理解 MCP 或模型配置。

商品库以商品公共信息和 SKU 档案管理原图、视频、尺寸、材质、卖点、自有/参考 Listing；商品资料可再次引用到任务中。销售地区、语言、平台、品牌和词库用于新任务预填。我们应保留真实商品资料的来源与人工确认状态，防止 AI 补全的信息被当成已证实规格。

工作流提供三种起点：自然语言、分步引导、模板。后续统一为“核对方案 → 补齐节点配置 → 少量测试 → 去结果位置核验 → 保存复用”，执行失败可以针对节点调整。它把流程与业务表格连接起来，产出能继续使用。

### 已核实的直接接入路径

- 图像/视频 API 基址：`https://ai-api.linkfox.com`，支持 `Authorization: Bearer <API Key>`。
- 商品套图 V4：`POST /image/v4/make/productMarketMaterial`，支持卖点、场景、白底、尺寸及 A+ 等素材类型。具体模型、尺寸、数量与费用必须从当前官方契约核对，不固定写死某个营销页示例。
- 创建响应 `data.id` 表示任务受理；不能立即标记生成完成。官方建议任务查询至少间隔 10 秒；套图文档的成功/失败状态为 `3` / `4`。
- 结果图片 URL 文档标注有效期 8 小时。接入后应在授权范围内及时落到我们的对象存储，保留外部任务 ID、来源和失败信息。
- 官方提供图像/视频 Skill 安装包；业务 Skill 文档另使用 `LINKFOXAGENT_API_KEY`。不要假设这与图像 API Key、网关模型 Key 可互换，也不要把安装命令原样当成生产服务执行。
- 涉及店铺、广告报表的技能还需要对应店铺授权。目录里出现“亚马逊报表”不能证明我们的账户有数据访问权。

推荐先做一个独立的媒体供应商 adapter，接入现有 ImageJob / Asset 链路。服务端保存租户凭据、提交任务、受控轮询、处理失败与费用、归档结果；前端展示任务状态和产物。它不是 OpenAI 对话模型端点，不能仅填进模型网关就宣称已接通。提交任务超时但上游是否受理未知时，先核对任务，避免盲目重试导致重复扣费。

## 妙搭：优先学方案与可见结果的联动

当前首页明确区分 **Plan：先聊需求，方案确认后再创建** 与 **Build：直接动手，把想法做成应用**，并提供应用开发、可视化报告、幻灯片、产品原型等入口和风格选择。我们可以对应成“先规划 / 直接执行”，把模型和连接选择放到次级配置。

官方介绍支持生成开发计划、对话迭代、选中页面元素或错误来指定修改上下文、消息排队、可视化调整、服务端日志和发布。值得借鉴的工作区是：左侧对话与计划，右侧预览/数据/日志，顶部显示运行与交付状态；实际布局需适配我们的画布和任务，不必套用其完整应用生成平台。

妙搭平台提供数据库、权限、隔离运行和发布等基础服务。技能参考还记录了应用自身 `/openapi/**` 的凭据范围、开发/线上环境与自动化配置；这些能力属于妙搭托管平台。不能把一段提示词、iframe 或 MCP 连接描述成已经实现了相同的应用生成、隔离沙箱和部署系统。

重要适配限制：公开的《妙搭应用能力特色和边界》（页面显示 8 月 20 日修改）正文明确注明托管应用“仅支持标准 HTTP 请求，不支持 WebSocket、SSE 等流式传输协议”。这是托管应用的能力说明，不是说妙搭编辑器自身不能流式交互。我们目前依赖 SSE 的 Agent 响应与通知核心应保留在现有后端；不能照搬迁入妙搭，或把 iframe 嵌入当作该限制已经解决。落地前再次核对平台最新支持范围。

如要与妙搭协同，建议由妙搭承载内部表单、轻量业务系统或报告，工作台通过目标应用真实声明的 API/Webhook 交互。接口以该应用 `docs/openapi.json` 的 method/path 为准；`lark-cli` 用于开发管理，不放进我们的生产请求链执行。创建触发器、启用触发器、发布应用和实际业务成功是不同状态。

## 对照本项目：保留什么、先补什么

以下是源码检查结果，不表示所有外部账户和供应商已配置。

| 项目现状 | 证据入口 | 优先改进 |
| --- | --- | --- |
| 工作台“最近任务”读取会话，点击进入聊天 | `apps/web/app/(app)/workstation/page.tsx` | 统一商品/项目与任务对象，记录目标、阶段、输入、产物和验收状态 |
| 模型网关、远程 MCP、工具审批已有真实服务端实现 | `modules/model-gateway`、`modules/mcp-client`、`modules/agent/runtime/approval.service.ts` | 保留现有能力，用连接状态、权限和最小测试区分“已配置”与“可使用” |
| 七个可执行技能与历史预留技能区分 | `modules/skills/skill-catalog.ts` | 增加有输入、输出、依赖、版本的业务模板；用户可复用，而不是只增加名称 |
| `/studio` 嵌入独立 GenScape，账户/模型独立；原生画布项目在 localStorage | `components/studio/genscape-studio.tsx`、`app/(app)/studio/native/page.tsx` | 先定义项目/产物契约与云端保存，再讨论跨应用会话与模型传递 |
| ImageJob / Asset / 对象存储链路存在，是否真实生成取决于 provider | `modules/image/image.service.ts`、`prisma/schema.prisma` | 所有结果关联任务、商品/SKU、原图、版本、供应商和实际状态 |
| 工作流有版本、触发器、运行和步骤记录 | `modules/workflow-engine/workflow.service.ts` | 将创建、测试、配置缺口、运行日志收束到同一个工作区 |
| Listing 的 `publishDraft()` 只改本地 live/published | `modules/listing-studio/listing-studio.service.ts:438` | 区分内容定稿、导出、提交平台、平台确认上线，不把本地标记称为真实上架 |
| Amazon/Shopify/TikTok 发布 adapter 返回模拟外部 ID，后续写 published | `modules/publish/adapters/`、`modules/publish/publish.service.ts` | 真实发布必须等平台回执；未接入时应明确不可用或仅供预览/导出 |

表中 `modules/` 相对 `apps/api/src/`，`components/`、`app/` 相对 `apps/web/`。本轮仅记录上述产品差距，未擅自改动发布和商品业务。

## 推荐实施顺序与验收

| 优先级 | 交付 | 验收条件 |
| --- | --- | --- |
| P0 | 完成状态与真实能力一致 | 未配置服务不会假成功；本地定稿、模拟结果、真实发布明确区分；失败可查原因 |
| P1 | 商品/项目 → 任务 → 产物闭环 | 同一个 SKU 的资料、对话、图片、Listing、画布和运行记录可以相互追溯；跨设备恢复 |
| P1 | 先规划 / 直接执行 + 结果工作区 | 需求生成可编辑方案；执行时可看阶段、预览、停止、失败项；修改结果保留版本 |
| P2 | 三条业务模板 | 商品套图、Listing 优化、经营日报各用一个实际 provider 和有限真实输入跑通；写操作保留现有审批 |
| P2 | LinkFox 媒体 adapter、妙搭应用连接器 | 配置与密钥分离；有真实任务/接口契约、费用提示、超时和失败处理；无账户时明确待配置 |
| P3 | 批量与团队复用 | 小样测试后批量运行；可限并发、看费用、单项失败重试、审批和导出；无重复提交 |

先把“上传商品原图与真实卖点 → 确认方案 → 生成套图和 Listing → 预览修改 → 审核 → 导出”做成稳定主流程，再扩展真实平台发布。通用应用生成和沙箱部署作为独立方向评估，不在本次调研中承诺已有实现。

## 来源

1. [LinkFox 实际首页](https://os.linkfox.com/)：本次未登录查看首页、技能分类和输入区域。
2. [第一次使用](https://wiki.linkfox.com/introduction/quick-start)：业务 Agent / 图片 / 视频与资产入口。
3. [商品库](https://wiki.linkfox.com/features/product-library)：SKU、素材、Listing 和任务引用。
4. [工作流搭建](https://wiki.linkfox.com/workspace/workflow-builder)：方案、配置、测试、保存与运行记录。
5. [LinkFox API 快速接入](https://wiki.linkfox.com/docs/linkfox-ai)：鉴权、异步任务和 URL 时效。
6. [商品套图 V4](https://wiki.linkfox.com/docs/linkfox-ai/product-suite-v4)：真实 endpoint、输入输出与状态。
7. [图像/视频 Skill 接入](https://wiki.linkfox.com/docs/linkfox-ai/skill)、[第三方 AI 助手安装业务 Skill](https://wiki.linkfox.com/resources/third-party-ai-skill-install)：两类接入文档。
8. [妙搭实际首页](https://miaoda.feishu.cn/home)：本次只查看通用入口、Plan/Build 菜单，没有打开或修改用户已有应用。
9. [飞书官方功能介绍](https://www.feishu.cn/content/article/7592171136612306139)：计划、对话、元素选择、调试与发布，文章日期 2026-01-06；与当前首页入口不同的旧称不当作最新 UI。
10. [妙搭公开帮助](https://bytedance.larkoffice.com/wiki/HDpQwwP91i9xvjk9apkciZ9Sn0d)、[应用能力特色和边界](https://bytedance.larkoffice.com/wiki/Aa3bwUJDpi7JzOkuWvlcQulInug)。平台接入边界另参考本机 `lark-apps` 技能及 OpenAPI Key、自动化参考，仅用于开发契约核对，未执行任何平台写操作。
