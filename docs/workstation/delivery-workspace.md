# 商品交付工作区

实现日期：2026-11-06。设计依据见 [LinkFox / 妙搭调研](linkfox-miaoda-review.md)。本次独立实现任务与交付流程，未复制竞品品牌资产、私有代码或应用沙箱。

## 使用流程

1. 打开 `/workstation`，创建项目，填写 SKU、品牌、目标站点、语言和已经核实的商品事实，上传本人原图。
2. 从商品套图、Listing 优化、经营日报或自定义入口创建任务。可以先规划或直接进入待执行阶段；初始方案是明确标注的业务模板，不是假称 AI 已生成的方案。
3. 编辑并确认方案。任务页选择真实模型连接，显式发送执行请求。项目事实作为用户资料注入，不能改变系统授权或自动批准外部写操作。
4. 右侧查看产物及来源；修改会增加版本，保留旧版。人工补充的 Markdown / JSON 与原生画布可以直接交付，不必调用收费模型。任务页另行同步图片排队、生成、归档及后处理状态。
5. 审核各系列的最新版本。全部通过且图片处理与产物关联完成后，任务才显示“已验收”。生成图片须完成永久归档；新修订会回到待审核，旧版不能代替新版审核。
6. 导出 Markdown / JSON。导出使用认证请求头，不将令牌放进 URL。

`/studio` 中的 GenScape 仍是独立应用，账户和模型配置独立。`/studio/native?taskId=...` 是本项目可版本化保存的原生画布；`artifactId` 可指定历史版本。它同时保留当前账户/任务隔离的本机检查点和 JSON 文件导入导出。云端版本冲突时保留本机编辑，不静默覆盖。

## API 与数据

基础路径 `/api/v1/workstation`：

| 资源 | 操作 |
| --- | --- |
| 项目 | `GET/POST /projects`，`GET/PATCH /projects/:id` |
| 任务 | `GET /tasks`，`GET /tasks/:id`，`POST /projects/:id/tasks`，`PATCH /tasks/:id` |
| 轻量进度 | `GET /tasks/:id/activity`，返回任务 / 项目版本、活跃图片标识及最近 20 条图片摘要 |
| 确认方案 / 重试 | `POST /tasks/:id/confirm-plan` |
| 产物 | `GET/POST /tasks/:id/artifacts` |
| 审核 | `POST /tasks/:id/artifacts/:artifactId/review` |
| 导出 | `GET /tasks/:id/export?format=markdown\|json` |

编辑、确认、审核、保存产物均带 `expectedVersion`；产物修订另带 `artifactKey` 和 `baseVersion`。服务端以 CAS 防止旧页面覆盖新版本。项目、任务、源素材、图片任务均校验 tenant + user；客户端提供的 CDN URL 不作为来源证明。画布内素材 URL 必须对应声明的本人已审核资产。

进度接口返回 `Cache-Control: private, no-store`，不返回项目事实、提示词、产物正文、素材 URL 或内部租约。页面可见且任务执行中或存在活跃图片时自动读取摘要，失败时退避；隐藏页面暂停请求，恢复可见时重新同步。`hasActiveImages` 同时包含图片生成和 `IMAGE_DELIVERY_PENDING` 后处理，活跃记录的判定不受最近 20 条展示上限影响。任务 / 项目版本变化后再加载完整详情，保留未保存编辑并提示冲突。详见 [执行可靠性与进度同步](delivery-reliability.md)。

状态：`draft → ready → running → review → completed`。失败/取消可重新确认方案回到 `ready`。一次只能有一个执行持有任务；运行 token 防止迟到的流或外部响应结束另一次执行。项目执行时保存事实快照；后续改项目资料不会改写历史执行事实。

数据库迁移均为追加式，不重置原表：`20261106090000_workstation_delivery` 增加 3 个交付实体表及 ImageJob 的供应商名称 / 任务 ID；`20261106120000_image_job_leases` 增加持久提交状态、执行租约与索引，并将旧版缺少供应商 ID 的未结束记录标记为提交未知，防止重发历史付费请求。

## LinkFox 官方图片服务

在 `apps/api/.env` 配置：

```dotenv
IMAGE_PROVIDER=linkfox
LINKFOX_API_KEY=<official-media-api-key>
LINKFOX_POLL_TIMEOUT_MS=600000
```

当前仅实现官方商品套图 V4：白底图、场景图、A+ 图。`count` 为 1–12，原图来自本人已审核的图片资产，须为供应商能访问的 HTTPS 地址；卖点/生成说明为 1–2500 字符。本适配器不传猜测的模型名、不接受任意供应商参数，也没有宣称支持官方视频服务。

- 提交：`POST https://ai-api.linkfox.com/image/v4/make/productMarketMaterial`。
- 查询：`POST /image/v2/make/info`，保持 int64 ID 字符串，至少间隔 10 秒。
- 受理不等于完成；任务状态 3 / 4 对应完成 / 失败，结果项 status 1 才成为产物。
- 接受 ID 后立即持久化。查询超时或失败保留 ID，不盲目重发生成 POST。`POST /api/v1/image/jobs/:id/reconcile` 显式查询原 LinkFox 任务，CAS 防止重复接管；仅在当前仍为 LinkFox provider 且本人任务存在 ID 时可用。
- 成功结果立即尝试镜像到本项目对象存储。官方临时 URL 有效期约 8 小时；镜像失败明确标为降级，临时源不能当成永久归档。
- 真实任务拒绝 mock 占位图；`routing` 不以 mock 兜底。不认识的 `IMAGE_PROVIDER` 启动失败，避免配置拼错悄悄进入演示。
- `GET /api/v1/image/provider` 返回配置/演示状态与支持功能，不回传密钥。密钥未配置在创建任务及积分预占前拒绝。

本地积分估算沿用本项目 pricing rule，**不等于 LinkFox 的实际供应商点数或账单**。接入生产前由管理员校准价格、额度和费用口径。供应商可能已受理但提交响应丢失时，无法凭空恢复未知 ID，必须先到供应商侧核对。不能自动重复扣费生成。

图片任务以数据库 `ImageJob` 持久调度，跨进程通过锁共用并发上限，租约续期与提交校验防止旧执行者提交迟到结果。确认尚未提交且预占有效的任务可在重启后恢复；已受理的 LinkFox 任务只查询原 ID。提交结果未知时保留积分预占并暂停，不自动退款或重新生成。`IMAGE_WORKER_ENABLED=false` 暂停自动领取，不取消上游已经受理的任务。

素材与 `done` 状态在同一事务中保存，同时标记 `IMAGE_DELIVERY_PENDING`，覆盖后续全部积分结算和任务关联操作；完成后才清除标记或记录最终异常。调度运行时，后处理 pending 自素材完成起超过 5 分钟会转为 `DELIVERY_RECONCILIATION_REQUIRED`，保留已生成素材及未结算预占，交由管理员核对，不自动重放。最终验收还会校验关联图片的输出已全部纳入最新产物，避免在图片完成至产物关联之间提前验收。

## 妙搭已发布应用 HTTP 桥接

这是面向管理员已发布应用的**自定义接口契约**，不是臆造的妙搭平台 OpenAPI，也不包含应用生成沙箱或部署系统。没有配置时按钮禁用。生产请求不会启动 `lark-cli` 子进程。现有 SSE Agent 继续运行在本项目后端。

```dotenv
MIAODA_APP_ENDPOINT=https://<your-published-app>/<your-declared-route>
MIAODA_APP_API_KEY=<route-bearer-token>
MIAODA_ALLOWED_TENANT_ID=<authorized-workbench-tenant-id>
MIAODA_ALLOWED_USER_ID=<authorized-workbench-user-id>
```

单个部署凭据只允许明确配置的 tenant + user，不能被其他账号借用。目标路径必须是目标应用实际声明并实现的 HTTPS POST 路由；浏览器请求不能覆盖地址、密钥或允许账号。

`GET /api/v1/workstation-apps/miaoda/status` 返回当前账号可用状态。用户确认后，`POST /api/v1/workstation-apps/miaoda/run` 提交 `{taskId,expectedVersion}`。服务端抢占任务，向固定目标发出：

```json
{
  "schemaVersion": 1,
  "requestId": "unique-run-token",
  "task": {"id": "task-id", "title": "...", "goal": "...", "plan": "..."},
  "project": {"name": "...", "sku": "...", "brand": "...", "marketplace": "...", "language": "...", "facts": "..."}
}
```

请求带 `Authorization: Bearer ...` 和 `Idempotency-Key: <taskId>:<requestId>`。目标应用必须鉴权并以 requestId 实现业务幂等，返回 HTTP 2xx + `application/json`：

```json
{"schemaVersion":1,"requestId":"same-run-token","ok":true,"result":{"report":"..."}}
```

结果最多 256 KiB，作为来源为 `miaoda` 的 JSON 产物进入待审核，不自动验收。非 2xx、错误包、非 JSON、不匹配 requestId 或超时都不会构造成功产物。超时不自动重试；用户须先核对目标应用执行记录，确认后再重新确认任务方案。

## 发布真实性

Amazon / Shopify / TikTok 当前提供校验与服务器端 JSON 导出，尚无真实提交适配器；发布请求明确拒绝，不生成假外部 ID。旧模拟记录隐藏未经核实的外部链接，遗留 queued/publishing 记录失败关闭。

Listing Studio 使用“保存新版本 → 对同版本审计 → 本地定稿”。定稿不设置真实上线状态，也不代表平台收到内容。编辑内容未保存、版本过期或没有同版本审计时不能定稿。

## 验证与运行边界

基础交付流程上一轮已验证画布云端保存与恢复、人工产物审核及修订、刷新后持久化和任务页小屏布局；发布页面明确展示三平台仅校验 / 导出，历史记录见 [交付验收记录](delivery-acceptance.md)。本轮完整回归为 API 1,215 项通过、6 项跳过，前端 46 项通过；真实数据库任务生命周期 11 组及运行中 HTTP 11 项通过，两端类型检查与生产构建成功，93 个页面均未超既有体积预算。详细结果见 [执行可靠性与进度同步](delivery-reliability.md#验证)。

本轮已通过的定向结果：图片单元 / 契约检查 36 项、真实 PostgreSQL 恢复检查 8 组；积分单元检查 10 项、真实 PostgreSQL 并发与过期保护检查 11 组；前端进度同步与交互检查 18 项。数据库验收使用隔离测试租户，完成后仅清理本次创建的数据。图片与外部供应商契约使用固定响应模拟；未执行真实 LinkFox 或妙搭收费调用。真实生成质量、耗时、账单及妙搭业务路由，仍需对应账户配置后做小样验收。

本轮浏览器在新构建上验证了交付阶段、下一步导航、图片空状态与同步，确认未保存方案在手动同步后保留、审核意见随对应产物版本恢复；390 × 844 视口无页面横向溢出，任务页控制台 error / warn 为空。上一轮 JSON 导出反馈、HTTP 导出内容及 `Content-Disposition` 已验证；浏览器自动化未捕获 download 事件，故不宣称文件已经保存到磁盘。

可复现核心检查：

```powershell
# apps/api
node node_modules/vitest/vitest.mjs run
node node_modules/typescript/bin/tsc --noEmit
node node_modules/@nestjs/cli/bin/nest.js build
node --env-file=.env node_modules/tsx/dist/cli.mjs scripts/verify-workstation-delivery.ts

# apps/web
node --test scripts/check-agent-stream.mjs scripts/check-notification-stream.mjs scripts/check-bundle-budget.test.mjs scripts/check-workstation-delivery.mjs scripts/check-studio-cloud.mjs
node node_modules/typescript/bin/tsc --noEmit
node node_modules/next/dist/bin/next build
node scripts/check-bundle-budget.mjs --json=.next/bundle-budget.json --top=6
```

运行中 HTTP 检查在 `apps/api` 下执行，默认访问 `http://localhost:3001/api/v1`，仅允许本机地址。先启动本地 API，并在选定的验收账号中通过界面创建一个标题以“验收示例”开头、至少含一份已保存产物的任务。脚本不创建账号、项目或任务，也不调用供应商；除登录外只读取数据或验证应被拒绝的请求。需要通过环境变量提供该账号的 `TEST_EMAIL` 和 `TEST_PASSWORD`，不要将真实凭据写进脚本、文档或提交到仓库：

```powershell
# apps/api；凭据交互输入，不写入终端命令历史。
$env:TEST_EMAIL = Read-Host '本地验收账号邮箱'
$localTestCredential = Get-Credential -UserName $env:TEST_EMAIL -Message '输入本地验收账号密码'
$env:TEST_PASSWORD = $localTestCredential.GetNetworkCredential().Password
try {
  node scripts/verify-workstation-http.mjs
} finally {
  Remove-Item Env:TEST_EMAIL, Env:TEST_PASSWORD -ErrorAction SilentlyContinue
  Remove-Variable localTestCredential -ErrorAction SilentlyContinue
}
```

可选 `TEST_API_BASE` 可覆盖 API 地址，但仍只允许 localhost / 回环地址。HTTP 检查数量随真实配置变化：妙搭未配置时验证提交被拒绝；媒体 provider 为 mock 时才验证演示图片不能冒充真实任务产物。不得为增加检查数量而将本地真实服务切成演示模式，也不能把未触发分支列为已通过。

持久调度覆盖已记录任务的领取、租约失效与安全恢复，不承诺恢复所有供应商或未知上游提交。已保留的 LinkFox ID 支持原任务查询；缺失 ID、结算或任务关联中断时仍需人工核对。当前没有自动账单补偿、一键重新归档或孤立存储对象清理；正式大批量生产还需配套这些运维能力及监控。验证脚本与运行前提见 [执行可靠性与进度同步](delivery-reliability.md)。
