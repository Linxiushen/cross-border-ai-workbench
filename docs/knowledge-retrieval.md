# 知识检索与长期记忆

## 数据边界

长期记忆和知识库具有不同的所有权：

| 数据 | 读取与修改范围 | 入口 |
| --- | --- | --- |
| 私人长期记忆 `UserMemory` | 当前 `tenantId + userId` | `memory_save`、`memory_recall`、`/memory`、GraphQL `memories` |
| 团队知识文档 `KnowledgeDoc` | 当前租户 | `/rag/ingest`、`/rag/docs`、`/rag/retrieve`、`knowledge_search` |

记忆的精确查询、分类列表和向量候选都按本人过滤。同租户的其他用户和未指定用户的旧记录不会自动成为私人记忆。删除私人记忆同样校验本人范围。时间轴、统计、清空、抽取记忆、黑名单和 DSAR 保持本人范围。

知识库目前采用团队共享设计。文档检索同时校验块和父文档的租户，只引用父文档状态为 `ready` 的块；可按文档标签过滤。上传未完成或失败的文档不参与检索。接口身份来自服务端认证，模型输入不能修改租户范围。

## 导入、重试与发布

导入任务可以向 `RagService.ingest` 传入服务端生成的固定 `docId`（导入 job 的 UUID）。同租户、同创建用户、同来源与 URI 的就绪文档直接返回，不再次计算嵌入。公开 `/rag/ingest` DTO 不接受这个内部幂等字段；普通上传仍生成新文档，不按标题合并。固定 ID 对应的任务内容应保持不变；要重新索引变化的源文件，应创建新导入任务。

嵌入失败、取消或发布事务失败时，文档标为 `failed`。`pending` / `failed` 重试使用同一个文档 ID，清理未完成的旧块。发布事务用带租户及状态条件的文档更新获取行锁，随后重读状态，并把旧块删除、新块写入和 `ready` 状态更新放在同一事务中。并发重试最终只发布一次；多个并发尝试仍可能重复计算嵌入，未宣称提供器只调用一次。已删除文档不会在延迟完成的嵌入之后自动复活，也不会让失败尝试覆盖另一个成功尝试的 `ready` 状态。

向量批次数量、维度、有限值及非零内容都会在发布前核查。最多索引 200 个块，超过上限会明确失败并要求拆分；不会将截断后的部分文档标为完整成功。正文原始长度上限为一百万字符，标题接口上限 200 字符，查询上限 4000 字符，标签最多 32 项且每项 1–64 字符。失败状态写入也可能受数据库故障影响，不能声称在数据库不可用时仍一定立即落盘。

## 模型与取消

`knowledge_search` 将当前 Agent 的 `modelConnectionId` 映射为结构化调用的 `connectionId`，并传递 `modelId`、`tenantId`、`userId` 和 `AbortSignal`。这些参数贯穿普通检索、HyDE 生成与排序、CRAG 评审与改写、自适应分类以及多查询检索。

显式选择模型连接后，内部生成通过 `StructuredOutputService` 使用同一租户连接。支持 Chat Completions、Anthropic Messages 和 Responses 三种协议。连接解析、模型能力检查或模型生成失败时，不会借用全局模型密钥；可以降级为直接文档检索。缺少结构化网关依赖或选择参数无效时会拒绝执行。

未指定连接的旧调用保留原有 Anthropic 路径。旧 SDK 禁用隐藏重试，并设置 60 秒单次期限；检索增强的结构化生成不进行额外重试。取消会传入模型 SDK、统一网关、嵌入提供器接口和内部检索等待，不会被降级处理或 `Promise.allSettled` 转为成功的空结果。HTTP 入库和检索请求断开时也会取消后续步骤。数据库读取与当前同步哈希嵌入不能在计算中物理中断；取消后停止等待，后续步骤会检查信号，不再发起候选查询或统计写入。

`memory_save` 在嵌入前后检查取消，并在写入前重新检查 Agent 执行租约。已经提交给数据库的写入会等待收尾；这不是对已提交写入的事务撤销保证。

## 响应速度与更新一致性

工具先用一个带租户、就绪状态和标签条件的存在性查询检查索引。没有可检索块时，返回 `retrievalMode: empty_index`，不调用分类、生成、排序模型，也不计算查询嵌入或扫描候选。有内容的知识库因此多一次轻量查询，继续使用既有增强策略。

`knowledge_search` 不使用按租户和输入保存十分钟的工具结果缓存。上传、索引就绪或删除文档后，同一问题必须看到新的索引状态。恢复结果缓存前，需要设计文档索引版本或可靠的变更失效机制；仅缩短 TTL 无法保证更新立即可见。

当前 `EmbeddingService` 实际接入的是 `mock-bow-256` 哈希词袋提供器。余弦分数反映字面近似，不能当作真实语义理解或置信概率。HyDE 和模型排序可以改善匹配，但不会把该嵌入提供器变成真实语义向量模型。文档正文来自已存储资料，引用时仍需标注 `docTitle`。环境变量里填写其他嵌入模型名称不会自动安装或启用尚未实现的提供器。

## 验证

在 `apps/api` 下执行：

```powershell
node node_modules/vitest/vitest.mjs run src/modules/rag/ingest-lifecycle.spec.ts src/modules/rag/rag.controller.spec.ts src/modules/embedding/embedding.service.spec.ts src/modules/rag/retrieval-lifecycle.spec.ts src/modules/rag/retrieval-gateway.integration.spec.ts src/mcp/tools/memory.tool.spec.ts src/modules/memory/memory.controller.spec.ts src/graphql/resolvers/me.resolver.spec.ts src/modules/skills/skills.service.spec.ts
node node_modules/typescript/bin/tsc --noEmit
```

这组回归覆盖私人记忆读取和删除隔离、取消后的记忆写入、技能准备及同步订阅取消、已就绪文档和标签过滤、空索引零模型调用、上传与删除后的查询更新，以及知识检索的模型继承与取消边界。

入库单测模拟事务队列与回滚，验证重试、并发发布、失败恢复、删除竞态、延迟写入和取消边界。它们不能代替真实数据库隔离级别及锁竞争验收。

2026-11-11 的本地基础设施验收另经过真实 PostgreSQL：两个相同 `docId` 的并发导入最终只发布 4 个块，无重复；第三次就绪重试不再调用嵌入；嵌入先失败后重试时，同一个文档从 `failed` 恢复为 `ready`。嵌入采用无外部调用的二维测试向量，不是生产语义提供器。

同一验收还覆盖队列候选集的真实数据库边界：100 条积压任务、5 次并发领取、每次上限 2，实际各领取 2 条且共 10 条唯一任务；两个 worker 处理 12 条任务时最高同时执行 4 条，未发现重复交付。领取 SQL 用 `MATERIALIZED` CTE 固定候选集，避免可被查询计划重复求值的 `IN (SELECT … LIMIT … FOR UPDATE SKIP LOCKED)` 作为容量保证。

可从仓库根目录运行已编译验收入口：

```powershell
node ops/workstation/verify-engineering-local.mjs --run --build=apps/api/dist
```

该命令要求 `apps/api/dist` 为当前已编译产物；也可用 `--build` 指定隔离构建目录。它先检查数据库和对象存储为本机地址，再使用随机租户标识创建文档、邮件、队列和对象测试记录，不创建业务账号或租户记录；收尾只删除本次记录。它会写入这些临时测试数据，不能当作只读检查。2026-11-11 的执行记录为 `.logs/engineering-two-hour-local.log`。这里只验证有限样本的正确性，没有测量付费推理延迟、生产吞吐或长期锁竞争。

HTTP 集成用临时本地服务器经过真实统一网关和三种协议处理器，验证生成、文档召回、排序、租户与模型选择及使用量归属。知识库候选为测试数据，不读取用户正文，不调用付费模型；这些测试不能作为真实供应商推理速度或真实数据库负载的测量。
