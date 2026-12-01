# Agent 响应与工程性能

本页区分平台准备、模型生成与浏览器渲染。首个 SSE 事件不等于首个模型文字；总耗时还包含工具执行、用户审批和最终持久化。优化结果必须注明测量范围，不能把本地合成耗时当成真实模型推理速度。

## 测量与回归

- 首字延迟（TTFT）：从发送请求到收到第一个非空 `text_delta`。同时记录请求确认、模型开始及完成，避免用提前发出的状态事件冒充首字。
- 准备耗时：安全检查、会话/附件权限、用户消息持久化、历史构造、模型与工具准备。
- 完成耗时：生成结束后，等待回复、会话时间戳与 trace 持久化完成，再发送 `done`。不能用提前确认完成来伪造速度。
- 合成测试：固定本地上游、固定数据量和可控延迟，验证并行准备、流式输出和取消行为，注明样本数与运行环境；不调用收费模型。正式负载测量应报告 p50/p95，少量调度样本只报告中位数和范围。真实模型 TTFT 仍受供应商排队、网络、上下文和工具调用影响。

本轮后端调整：历史消息的附件权限验证改为按租户一次批量查询，仍逐项检查 URL、MIME、存储路径及审核状态；40 条历史都有附件时，相关资产查询从最多 41 次降到 2 次。用户消息写入后，标题更新和历史读取并行；使用 `allSettled` 等待在途写入，保留取消期间的会话执行锁。历史附件校验与本轮文档抽取并行，图片描述请求跟随客户端取消。

OTel `agent.converse` span 新增 `neptune.agent.prepare_ms` 与 `neptune.agent.first_text_ms`，便于在真实部署中区分平台准备与首个模型文字。

工具目录的三项独立来源读取并行，模型连接解析也与目录准备并行。以下是 2026-11-05 本地固定延迟 fixture 的 7 次样本中位数；旧值来自模拟原先串行顺序的 reference，新值运行当前实际 service/runtime，模型 transport 为立即返回的内存 stub：

| 准备阶段 | 串行 reference | 当前实现 | fixture 条件 |
| --- | ---: | ---: | --- |
| 工具目录加载 | 139.81 ms | 47.02 ms | 三项来源各固定等待 40 ms |
| 模型连接与工具目录准备 | 233.25 ms | 93.85 ms | 另加模型连接解析固定等待 80 ms |

这些数字只证明独立准备工作的调度减少了串行等待，不是端到端请求 TTFT、真实供应商响应或生产吞吐量。复现方式（`apps/api` 目录）：`node node_modules/tsx/dist/cli.mjs scripts/benchmark-agent-preparation.ts`。脚本不使用网络、数据库、凭据或真实模型；输出样本数、中位数、最小值和最大值，操作系统定时器与负载会影响绝对值。

浏览器首个文字片段立即派发，后续文字以 32 ms 窗口合并，工具事件、修订及消息切换前先清空文字，避免每个 token 都触发一次完整对话渲染。受控测试中 1,000 个快速 token 的文本派发不超过 33 次，并校验文本完整和顺序。该结果描述更新次数，不代表模型生成速度。

通知流改用带 `Authorization` 请求头的 fetch SSE，令牌不再出现在该连接的 URL 中；标签页隐藏时停止通知连接、退避和轮询，恢复可见时重新同步。卸载和取消会释放 reader，忽略迟到响应。保留命名事件、退避重连和前台轮询降级。本次仅覆盖全局通知铃铛，不表示其他 SSE 消费者已迁移。

本地端到端核验通过：使用既有测试账户登录，经 Web 的 `/api/v1/notifications/stream` 代理携带 Bearer 请求头，实际收到 `ready` 和 `unread-count` 命名事件后取消连接。未创建业务通知或调用模型。工作台页面已完成账户、余额、会话列表与 MCP 目录加载。

验证结果：API 82 个测试文件通过、1 个跳过，1,095 项通过、6 项跳过；API TypeScript 检查通过。Web 的 Agent 流、通知流和预算 fixture 共 18 项通过。未测量真实外部模型 TTFT，目前不作模型加速百分比承诺。

## 页面 JavaScript 门禁

`apps/web/scripts/check-bundle-budget.mjs` 读取生产构建 manifest，只统计公开页面。每页包含共享 runtime、所有祖先 layout/template 和页面本身，按 chunk 路径去重。layout、loading、错误边界和 API route handler 不被列成独立页面。路由使用 `app-path-routes-manifest.json` 的公开地址，组名不会混入预算键。

同时报告未压缩字节与各 JS 响应独立 gzip 后字节之和。gzip 是传输量估计，实际部署可能使用 Brotli、缓存或不同压缩设置；数据不包含 CSS、图片、按需加载 chunk 和兼容性 polyfill。因此它是 JS 回归门禁，不是页面完整下载量或浏览器性能评分。缺失 chunk、坏 manifest 或空路由会直接失败，避免假通过。

2026-11-05 优化前生产构建的校准数据：

| 页面 | 未压缩 JS | gzip 估计 | 未压缩预算 | gzip 预算 |
| --- | ---: | ---: | ---: | ---: |
| 普通页面（最高 `/amazon`） | 614 KiB | 188 KiB | 650 KiB | 200 KiB |
| `/workstation` | 576 KiB | 177 KiB | 650 KiB | 200 KiB |
| `/chat` | 804 KiB | 248 KiB | 830 KiB | 255 KiB |
| `/skills/[key]` | 724 KiB | 223 KiB | 750 KiB | 230 KiB |
| `/studio/native` | 678 KiB | 207 KiB | 700 KiB | 215 KiB |

这三项例外暂时锁定现有较大页面约 3–4% 的回归余量；不是理想体积目标。应优先拆除首屏不需要的依赖，优化构建后收紧例外。预算保存在 `apps/web/scripts/bundle-budgets.json`，CI 在生产构建后执行检查并保存 JSON 报告。

2026-11-06 加入通知连接改造后的最终生产构建复核：91 个公开页面均在预算内，113 个唯一 JS chunk；`/chat` 为 807.6 KiB raw / 249.3 KiB gzip，`/workstation` 为 579.5 / 178.8 KiB。相较校准构建的精确值，`/chat` 增加约 4.0 KiB raw / 1.6 KiB gzip，来自流式解析、批处理与通知连接代码；本轮并未缩小首屏 JS 包。优化集中在准备工作的等待、渲染更新频次及流式健壮性，预算保持原校准值，没有为最终构建放宽。Web 生产构建及其 TypeScript 检查通过；本地 API 就绪检查确认数据库与对象存储可达。

```powershell
# 仓库根目录：纯 Node fixture 测试，无网络和服务依赖
node --test apps/web/scripts/check-bundle-budget.test.mjs
node --test apps/web/scripts/check-agent-stream.mjs apps/web/scripts/check-notification-stream.mjs

# apps/web：在已有生产构建上读取报告，不重新构建
node scripts/check-bundle-budget.mjs --json=.next/bundle-budget.json
```

`--budget` / `BUDGET_KB` 现在明确表示 gzip KiB；`--raw-budget` / `BUDGET_RAW_KB` 表示未压缩 KiB。全局覆盖会替代已登记的页面例外；`BUDGET_OVERRIDES` 为公开路由到 `{ "rawKb": 650, "gzipKb": 200 }` 的 JSON 映射。`--no-fail` 仅忽略超预算，不忽略坏构建或无效配置。
