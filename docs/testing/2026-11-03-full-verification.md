# 全项目测试报告

日期：2026-11-03（Asia/Shanghai）。对象：当前本地工作区，包括工作站、模型网关、全站材质 UI 及本轮缺陷修复。测试基于已有本地依赖和实际生产构建；当前工作区含未提交改动，因此报告不对应某个已发布 Git commit。

环境：Windows / PowerShell，Node v24.19.0，Next 15.5.25，Vitest 4.1.11，Prisma 5.22.0，Playwright 1.60.0。CI 声明 Node 22；本轮未在其 Linux runner 上执行。

## 结论

功能回归已通过：API 73 个测试文件、904 项测试全部通过；完整浏览器 E2E 28/28；实际 HTTP 网关与认证检查 48/48；UI 修复定向复验 72/72。Web 与 API 生产构建通过。

项目仍有明确未通过项：生产依赖审计有 4 项 Critical、34 项 High 公告；前端 JS 包体超过现有预算；桌面原生打包存在配置缺口且本机缺 Rust 工具链。不能据此报告认定项目已达到无阻断上线标准。

## 测试结果

| 范围 | 最终结果 | 实际覆盖与限制 |
| --- | --- | --- |
| API 单元与集成 | 904/904，73 文件，0 失败、0 跳过 | 含真实 PostgreSQL 账本测试、网关安全与 SSE、任务编排、认证、辅助信息隔离与参数校验；Vitest 13.56 秒 |
| 浏览器完整流程 | 28/28，0 失败、0 跳过、0 flaky | 最终统一源码，Edge Chromium / Playwright；41.9 秒；注册、登录、管理员、租户隔离、会话与草稿持久化、扫描创建、套餐、PDF |
| 实际 HTTP / 安全边界 | 48/48 | 两种网关协议、发现模型、探测、SSE、数据库消息、导出、401/403、SSRF、密钥脱敏、跨租户拒绝、异常上游与禁用连接 |
| 全站响应式基线 | 88 路由、194 个尺寸快照 | 修复前构建的布局/资源基线，包含合成成功、空态与 503；75 静态、13 动态；1440/390 宽度，核心 6 页补 320/768/1024；未见文档横溢或缺失静态资源 |
| UI 基础交互 | 10/10 | 表单校验、密码显隐、错误恢复、连接弹窗 Escape、移动导航焦点与恢复、搜索空状态 |
| UI 修复定向回归 | 72/72 | 最新构建：五设置页两宽故障→重试恢复，20 张截图；17 页字段名称；首页、定价、店铺集成页及共享导航收集的 56 条唯一站内 href 均 200；未重新全量跑 194 快照 |
| Web / API 类型与构建 | 通过 | 最新生产构建包含本轮修改；Web 生成 79 个静态页面 |
| Prisma / 数据迁移 | 通过 | schema validate；生成客户端/schema 一致；原库只读差异检查无漂移；独立空库重放全部 18 条迁移 |
| SDK | 通过 | TypeScript 构建及 Node 实际导入，8 个导出 |
| CLI | 修复后通过 | TypeScript 构建及 `node dist/index.js help` 实际启动 |
| 浏览器扩展 | 修复后通过 | TypeScript 及 esbuild；未进行真实浏览器安装验收 |
| Mobile | 部分验证通过 | TypeScript 与 Expo 依赖版本检查；未执行 Android/iOS 真机或安装包验证 |
| CI 配置 | YAML 解析及新增检查确认通过 | 增加 CLI 启动 smoke、扩展类型/构建、显式账本测试数据库；E2E 显式使用隔离 mock；未执行 GitHub Actions 远程流水线 |
| 依赖安全审计 | 未通过，exit 1 | Critical 4 / High 34 / Moderate 40 / Low 12 |
| Web JS 包体预算 | 未通过，exit 1 | 250 kB 未压缩 JS 阈值；98 个 manifest 条目均超标，含布局/错误/元数据条目，并非 98 个独立业务页面 |
| Desktop 原生包 | 未执行，存在静态配置问题 | 缺 cargo/rustc、配置图标缺失、frontendDist 指向不存在的路径；SSR Next 产物也不能直接当静态站嵌入 |

不同层级的测试与断言有交叉，以上数字不相加为独立功能数量；截图数量也不代表所有业务分支通过。

## 已修复并复验的问题

| 问题 | 修复与验证 |
| --- | --- |
| 刷新令牌可冒充访问令牌 | 原实际 `/auth/me` 返回 200；现在拒绝 refresh/其他用途及缺失身份字段，返回 401。兼容现有无 type 的合法 access token；10 项单测和实际 HTTP 通过 |
| Mock Agent 任务完成仍显示 0/3 | 补齐步骤 pending/running/done/failed/skipped 事件，真实反映依赖与状态 |
| 无文案模型却虚报完整成功、出现 undefined | 结构化 `output.error` 视为失败，依赖失败跳过，使用实际标题/要点字段。无模型场景明确显示 2/3 与“文案模型未配置”；可控真实产物覆盖 3/3，6 项新增单测及 E2E 通过 |
| 上游响应拒绝或超限时未释放流 | 非成功状态、非 JSON、超限及读取异常时取消 body/reader，再释放锁；3 项真实 ReadableStream 回归通过 |
| 账本测试 setup 失败可能无租户条件清理 | 只允许显式 TEST_DATABASE_URL，延迟创建 Prisma；有已创建 tenantId 才清理，finally 断开；默认安全跳过，隔离库 6 项通过 |
| 五个设置页 Promise 未处理、永久 loading 或失败显示空/零 | analytics、audit、billing、memory、quota 明确加载/失败/成功与重试，隐藏失败统计；memory 防旧请求覆盖；quota 零上限防 NaN。两宽故障注入与恢复通过 |
| 17 页 30 个字段缺少可访问名称 | 补现有 label 关联或具体 aria-label；可见字段复验通过。这不是完整 WCAG 合规认证 |
| 四个不存在的导航地址 | 移除 `/contact`、`/legal/privacy`、`/legal/terms`、`/ads` 引用，改为真实 GitHub 反馈、隐私设置、LICENSE、广告工作台；当前链接复验通过 |
| 会话辅助信息缺少完整归属过滤 | 分支标题与待审批工具输入查询补齐 tenantId/userId。8 项新增回归验证本人可读、同租户他人及跨租户不可读；审批仅返回未过期 pending 项 |
| 非法会话 ID 触发数据库错误并返回 500 | 五个会话路径、fork 消息 ID 与 converse 会话 ID 增加 UUID 校验；16 项真实 Nest HTTP 回归验证非法 ID 在服务调用前返回 400、合法 UUID 及新会话正常透传 |
| CLI 编译成功但运行 ESM 模块找不到 | 六个相对 import 补 `.js`，TypeScript 使用 NodeNext；实际 help 退出 0，并纳入 CI |
| 扩展构建成功但有 12 个 TypeScript 错误 | 三入口设为独立模块，去除污染全局的 chrome any 声明；类型与打包均通过，并纳入 CI |
| 旧 E2E 的入口、文案与 SSE 状态码断言过时 | 修正工作站默认入口、会话定位、合法 201 SSE 状态；加强持久化和无权限断言，完整 28 项重新运行通过 |

公开隐私政策、商业服务条款仍应由实际部署运营方提供；现有隐私设置及开源 LICENSE 不替代这些文件。

## 尚未解决的上线问题

### 生产依赖安全公告

只读 registry 审计重复确认如下 Critical 项。版本来自当前 lockfile；修复版本以本次审计返回为准。

| 依赖 | 当前版本 | 公告修复版本 | 公告 |
| --- | --- | --- | --- |
| proxy-addr | 2.0.7 | >=2.0.8 | [GHSA-jqcg-44mw-7w3h](https://github.com/advisories/GHSA-jqcg-44mw-7w3h) |
| shell-quote | 1.10.0 | >=1.11.0 | [GHSA-pqg4-j6r4-53mv](https://github.com/advisories/GHSA-pqg4-j6r4-53mv) |
| next | 15.5.25 | >=15.5.28 | [GHSA-2464-fhr4-w9xw](https://github.com/advisories/GHSA-2464-fhr4-w9xw) |
| dompurify | 3.4.15 | >=3.4.17 | [GHSA-cg2g-xh64-v4q7](https://github.com/advisories/GHSA-cg2g-xh64-v4q7) |

这些是依赖公告命中，不表示本次已实证每个漏洞在部署中可利用；仍需按依赖路径升级、更新 lockfile 并回归。shell-quote 涉及 Mobile/Expo 工具链传递依赖。当前 package.json 还固定了旧 shell-quote override，升级时需要同时处理。

本轮未安装或升级依赖。当前本机 fallback pnpm 版本提示忽略旧 `package.json` 的 `pnpm.overrides`，而 CI 固定 pnpm 9.12.0；后续应使用仓库指定版本统一安装方式。本轮没有完成全新 clone / frozen-lockfile 安装验收。CI 的 Critical 门禁保持启用，目前审计会使该 job 失败。

### 前端性能预算

现有脚本按构建后未压缩 JS 计算，阈值为每条目 250 kB。最大项 Chat 为 615.5 kB，Skills 为 544.7 kB，Studio 为 504.2 kB，最小共享基线约 345.4 kB。98 个条目全部超预算；总和重复包含共享 chunk，不能当作唯一总下载量。

Next build 中的 First Load JS 压缩估算与该脚本的 raw bytes 口径不同。本轮没有调高阈值、忽略失败或执行包体架构重构。需要分析共享客户端依赖、按需加载与重型图表/编辑器拆分，再按相同阈值复测。本次未测 Lighthouse、真实用户 Web Vitals 或弱网性能。

### 原生与外部系统边界

- 正常本地 API 的模型网关加密配置尚未完成：`MODEL_GATEWAY_MASTER_KEY` 和兼容回退 `BYOK_MASTER_KEY` 均未配置，保存模型凭据会返回 503。隔离测试使用独立随机主密钥验证协议；不能把该通过结果当成本地真实网关已可用。部署时应配置并妥善保存加密主密钥；本轮没有代填或更改原配置。
- Desktop：`apps/desktop/src-tauri/tauri.conf.json` 的 `frontendDist` 为 `../../../web/.next`，解析后目标不存在；5 个配置图标缺失。本机无 Rust 工具链。仅改相对路径也不能解决 SSR Next 的嵌入运行方式，需要确定服务承载方案后实际打包。
- Mobile、浏览器扩展未做真实设备/安装流程验收；浏览器全流程只在 Edge Chromium 跑过，未覆盖 Safari、Firefox。
- 真实付费模型、外部网关产品、OAuth、支付扣款、邮件送达、真实电商数据、生产环境部署均未调用验收。未执行持续压测、故障切换、备份恢复演练或完整渗透测试。
- API 测试通过不代表所有旧子系统的全部边界已证明；现有账本并发测试初始额度足够，未覆盖额度耗尽时争抢边界。本次未采集行/分支覆盖率。

## 测试隔离与服务状态

浏览器 UI 矩阵使用明确合成 API 数据及 503 故障注入，未写实际业务数据。完整 E2E 与 HTTP 测试使用独立 API3012、空库迁移后的专用 PostgreSQL 数据库、专用 S3 bucket 和 Redis DB15。正常 API3001 的原数据库没有注册测试账号或执行 seed。

认证、权限、草稿和消息持久化使用实际 QA API/数据库。模型、图片、搜索、embedding 使用模拟配置；两种网关协议连接到本机 3013 的确定性 HTTP fixture，最终单轮实际发起 8 次上游 HTTP 请求，外部模型调用为 0。PDF 用例为完整前端 fixture，包括合法 UUID、身份与 forks 接口，未覆盖 API 请求会被拒绝；实际验证浏览器生成和下载文件，无真实后端请求。最终完整 28 项已在权限/UUID 修复及该 PDF fixture 修订后统一重跑通过。机会扫描仅证明创建/读取/权限，套餐检查不付款。

QA JWT、网关密钥随机生成并仅在内存使用，报告和截图不包含密码、token 或 API key。测试保留业务隔离，未修改正常 API 的模型配置，未改写原数据。

Web3000 已重建并运行本轮 UI 修复；登录页 HTTP 200。正常 API3001 保留原进程与原配置，live/ready 均 200，未登录会话接口 401；本轮新增后端修复已通过独立 API 验证，但未加载到该旧进程，后续正常重启才会生效。本轮未重启其既有后台任务、未执行原库 seed。

专用测试资源已在双方测试完成后精确清理：API3012 原 PID23980 已退出且端口无监听；`linkfox_qa_20261103_gateway_7d3fa1` 数据库已删除，原 `linkfox` 数据库仍在；`linkfox-qa-20261103-gateway-7d3fa1` 存储桶及本轮最后生成的 1 个测试图片对象已删除；Redis DB15 仍为空，未执行 flush。以上仅为可重新生成的隔离测试数据，已删除数据不再保留；本地 JSON、报告和截图证据保留。3013 fixture 自动关闭，正常 API3001 仍为原 PID37424、health 正常。

## 复现与证据

需要先建立独立测试 API、数据库、Redis 空命名空间与 S3 bucket，使用 mock 并去掉生产模型密钥。不要把生成类 E2E 指向生产服务；`E2E_ALLOW_MODEL_GENERATION=1` 只允许 loopback，但不能替代服务隔离。

使用本地已安装工具的主要命令：

```powershell
# apps/api；TEST_DATABASE_URL 必须明确指向独立测试库
.\node_modules\.bin\tsc.cmd --noEmit --incremental false
.\node_modules\.bin\vitest.cmd run
.\node_modules\.bin\nest.cmd build
.\node_modules\.bin\prisma.cmd validate --schema prisma/schema.prisma

# apps/web
.\node_modules\.bin\tsc.cmd --noEmit
.\node_modules\.bin\next.cmd build
node scripts/check-bundle-budget.mjs --top=8

# packages/cli（先构建 SDK）
.\node_modules\.bin\tsc.cmd -p tsconfig.json
node dist/index.js help

# apps/extension
.\node_modules\.bin\tsc.cmd --noEmit
node build.mjs

# 仓库根目录；registry 网络可用
pnpm audit --prod --audit-level critical
git -c core.autocrlf=false diff --check
```

完整浏览器运行方式与模拟边界见 [e2e/README.md](../../e2e/README.md)。本地未重新安装依赖；以上构建执行使用已有 `.bin`，避开会自动安装的本机 pnpm build 包装行为。

本机原始证据保存在已忽略的 `_shots/`，没有作为源码发布。报告本身保留主要结果，其他人无需持有 QA 密钥即可理解结论：

| 证据 | 内容 |
| --- | --- |
| `full-test-api-isolated-vitest.json` | 最终 904 项 API 结果 |
| `full-test-e2e-final-consistent.json` | 最终统一源码的完整 28 项浏览器结果 |
| `full-test-live-gateway-before-fix.json` / `full-test-live-gateway-results.json` | 认证缺陷修前 47/48 与修后 48/48 |
| `full-test-ui-results.json` / `full-test-ui-targeted-results.json` | 全路由基线及修复定向结果 |
| `full-ui/` / `full-ui-targeted/` | 194 张基线及 20 张故障/恢复尺寸截图 |
| `full-test-bundle-report.json` | 最新构建包体预算失败证据 |
| `full-test-api-results.md` / `full-test-e2e-results.md` / `full-test-ui-results.md` | 分项详细记录 |

本轮未创建 commit、未推送 GitHub、未发布部署。
