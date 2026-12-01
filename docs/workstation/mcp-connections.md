# MCP 与自定义 HTTP 工具接入

工作站内有两类外部工具接入。`mcp-client` 实现真正的 MCP Streamable HTTP：初始化会话、协商协议、发现工具、调用工具、终止会话。`custom-mcp` 是兼容旧路由名称的 HTTP 工具适配器，使用固定 GET / POST 端点和手动填写的 JSON Schema，不实现 MCP 握手。

## 接入与使用

1. 在「设置 → MCP 连接」中选择官方端点配方，或填写自定义 Streamable HTTP 端点。
2. 按服务要求填写完整 Authorization 值。公开文档服务可以留空。创建时会执行真实初始化和工具发现；失败仍保留配置，并显示错误状态。
3. 只有启用且成功验证的连接会提供 Agent 工具。编辑任何配置都会立即清除旧工具清单，需再次握手。
4. 在支持外部工具的 Agent 中发起任务。远端工具的只读提示仅供参考，执行前仍需用户确认。

预置目录提供 DeepWiki、Microsoft Learn、OpenAI Docs、Context7、GitHub 只读、Firecrawl 与 Exa 的官方文档来源。配方存在不等于服务已连接；可用性、工具数量、鉴权和额度以真实握手及上游账号为准。没有自动填充的 token，也不会自动创建第三方账号。

## API

以下路由位于 `/api/v1`，需要工作站 JWT，tenantId 始终来自当前身份。

| 方法与路径 | 行为 |
| --- | --- |
| `GET /mcp-client/catalog` | 官方端点配方及来源，`verification=documentation_only` |
| `GET /mcp-client/servers` | 当前租户连接与经过筛选的缓存工具 |
| `POST /mcp-client/servers` | 管理员创建连接，并对启用的连接进行真实发现 |
| `GET /mcp-client/servers/:id` | 当前租户连接详情，不返回凭据 |
| `PATCH /mcp-client/servers/:id` | 管理员编辑并使旧发现结果失效 |
| `DELETE /mcp-client/servers/:id` | 管理员移除连接 |
| `POST /mcp-client/servers/:id/test` | 对启用的连接重新初始化并更新工具清单 |
| `GET /mcp-client/servers/:id/tools` | 仅返回当前启用且验证成功的工具 |

创建和更新字段是 `name`（1–60 字符）、`url`、`transport=streamable_http`、可选 `authHeader`、可选布尔 `enabled`。更新时不传 `authHeader` 会保留原凭据，传空字符串会清除。`credentialState` 为 `none`、`encrypted` 或 `requires_resave`。旧版 `sse` 双通道传输、OAuth 授权流程和服务端主动调用当前不支持。

不提供绕过 Agent 审批的 MCP 工具执行 REST 路由。内部调用会核对工具是否仍在当前清单，验证参数，并绑定任务准备时的连接配置摘要；审批期间配置发生变化时，需要重新发起任务。

## 部署配置与数据保护

保存有凭据的连接前，部署环境需配置 `MODEL_GATEWAY_MASTER_KEY` 或已有的 `BYOK_MASTER_KEY`，至少 16 字符；64 位十六进制值直接作为 256 位密钥。凭据使用随机 nonce 的 AES-GCM 加密并复用现有数据库字段，不需要新增 MCP 表或迁移。妥善保留主密钥；更换密钥后旧凭据需要重新保存。

历史明文凭据不会自动继续使用，管理员需在连接设置中重新保存。公开响应只提供是否配置凭据；历史 URL 的 userinfo、query、fragment 会被移除，历史未经过脱敏的错误不会直接展示。

外发 HTTP 复用模型网关的安全传输：解析全部 DNS 地址并检查公共地址范围，固定已验证 IP 并保留 Host / TLS SNI，拒绝重定向，限制响应与耗时。配置 URL 不接受内嵌凭据、query 或 fragment。确需连接本地部署时，由部署管理员在 `MODEL_GATEWAY_ALLOWED_ORIGINS` 中配置精确 origin，例如 `http://127.0.0.1:8080`；这不由普通租户请求自行放行。自定义 GET 工具的运行参数会在基础 URL 验证后独立编码，最多 100 项 / 16 KiB，并拒绝控制字符。

owner / admin 可管理连接。租户隔离在服务端生效，不能通过传入其他租户的连接 ID 获取或调用工具。配置探测写回同时核对原配置与时间戳，避免较慢的旧探测覆盖新配置。

## 协议与验证范围

支持协商版本 `2025-03-26`、`2025-06-18`、`2025-11-25`。响应支持 JSON 和 SSE，包括多行 data、分块 UTF-8、LF / CRLF / CR 行结束。JSON-RPC ID 必须精确匹配；通知、错误和结果不会互相冒充。发现与调用使用短会话，收到结果后会取消仍打开的响应流，并以最多 1 秒的独立请求尽力终止会话。不会自动重试 `tools/call`。

| 资源 | 上限 |
| --- | --- |
| 整次工具发现 | 30 秒，另加最多 1 秒会话清理 |
| 整次工具调用 | 60 秒，另加最多 1 秒会话清理 |
| 单个 MCP 响应 | 2 MiB |
| 工具发现 | 10 页 / 200 个工具；循环游标、重复名称或截断会报错 |
| 单个工具 schema | 32 KiB |
| 调用参数 | 256 KiB / 32 层嵌套 |
| 自定义 HTTP 工具响应 | 64 KiB，超出即失败，不伪装为完整结果 |

参数验证使用明确的 JSON Schema 子集，执行 `type`、`enum`、`const`、`required`、嵌套 `properties` / `additionalProperties`、`items`、长度 / 数值 / 属性数范围、`multipleOf`、`uniqueItems`、`allOf` / `anyOf` / `oneOf`。同级约束一起生效，字符串长度按 Unicode 码点计算。Schema 深度限制 16 层，验证预算 20,000 次节点判断。正则、`$ref`、条件 schema 等尚不支持的约束会明确阻止调用，不会静默忽略。`outputSchema` 当前仅为自定义 HTTP 工具的描述信息，不宣称已经验证上游输出。

## 本地验证

在 `apps/api` 运行：

```powershell
& .\node_modules\.bin\vitest.cmd run src/modules/mcp-client src/modules/custom-mcp src/modules/model-gateway/gateway-http.service.spec.ts
& .\node_modules\.bin\tsc.cmd --noEmit --incremental false
```

测试使用本机临时 HTTP 服务与受控数据库替身，不需要第三方 API key，不调用收费上游。测试覆盖真实 JSON / SSE 会话、分页、取消、超时与会话清理，以及租户隔离、权限、凭据加密、旧缓存失效、配置并发、参数验证、DNS / 重定向限制和响应边界。远程官方服务的真实可用性仍需在实际部署网络中单独验证。
