# 基础设施、启动与只读诊断

本轮将本地启动、构建产物与生产容器的入口统一，并补齐依赖就绪判断和配置诊断。保留现有 NestJS、Prisma/PostgreSQL、S3/MinIO、Next.js 与 OpenTelemetry，不引入另一套队列、数据库或无人使用的依赖。尚未执行生产部署、自动迁移或真实模型调用。

## 一键诊断

在仓库根目录运行：

```bash
# 无需包管理器，推荐作为故障排查的首个命令：
node ops/doctor.mjs
node ops/doctor.mjs --json
# 使用仓库固定版本的 pnpm 时：
pnpm run doctor
pnpm run doctor --json
pnpm run doctor --offline
pnpm run doctor --strict
pnpm infra:doctor
pnpm test:infra
```

`doctor` 读取 `apps/api/.env`，进程环境变量优先；不读取根目录可能用于其他 Compose 栈的 `.env`。它检查 Node 版本、正在使用的 pnpm 与仓库固定版本、API/Web/Prisma 安装情况、标准 API 构建入口、必要环境变量、网关加密主密钥、API live/ready、登录页、配置中的依赖 TCP 端口，以及 `prisma migrate status`。密钥只显示 `present` / `missing`，不输出连接 URL、数据库错误、响应正文、Prisma 原始日志或任何模型凭证。使用 `pnpm run doctor` 或别名 `pnpm infra:doctor`，避免新版 pnpm 自带的 `doctor` 命令遮蔽项目脚本。

退出码为 `0` 表示没有失败项，`1` 表示存在失败项；`--strict` 也会将警告视为失败。`--offline` 跳过 TCP、HTTP 和数据库探针，仅执行本地检查和 Docker Compose 版本查询。它不启动/停止服务、不安装软件、不生成图片、不执行 Agent 工具、不请求模型生成，不执行 `migrate deploy`、`db push`、`migrate resolve` 或 `reset`。

迁移检查只核对 Prisma 的迁移历史，不等同于完整 schema drift 验证。TCP 可连接也不等同于认证成功；数据库和存储的实际就绪状态另由 API `/health/ready` 检查。`Docker Compose installed` 只证明客户端存在，不证明 Docker 引擎已启动。标准构建文件存在也不证明产物与源码同步。

生产必须配置持久化 `BYOK_MASTER_KEY`。模型网关凭证存储可使用 `MODEL_GATEWAY_MASTER_KEY`，或复用 `BYOK_MASTER_KEY`。已有加密数据的部署不能随意更换主密钥；更换密钥需要配套重加密方案。原始密钥继续仅保存在服务端，配置导出不应包含密钥。

## 固定包管理器

仓库固定 `pnpm@9.12.0`。通过 Corepack 激活该版本，然后运行安装命令：

```bash
corepack enable
corepack prepare pnpm@9.12.0 --activate
pnpm --version
pnpm install --frozen-lockfile
```

较新 pnpm 可能不再读取 `package.json` 中的 `pnpm.overrides`，不能将全局新版本视为无条件兼容。本次没有替换开发者的全局工具链。`pnpm run doctor` 会检查当前脚本的包管理器版本；直接运行 `node ops/doctor.mjs` 时，它无法从脚本环境确定正在使用的 pnpm，只提示使用固定版本。本机 pnpm 11 还会在运行 package script 前尝试自动安装依赖，本次因无 TTY 中止；因此在包管理器版本不正确时使用直接 Node 入口，不通过自动重装修复环境。

## 本地依赖与启动

新的环境使用根目录 `docker-compose.yml` 启动 PostgreSQL、Redis 和 MinIO。开发依赖仅绑定宿主回环地址。MinIO 初始化任务等待存储健康，再幂等创建私有 bucket；认证或初始化错误会退出，不无限循环掩盖失败。不要对含有业务数据的卷运行 `docker compose down -v`。

已有数据库先备份并检查迁移历史。特别是曾通过 `prisma db push` 建表的环境，`migrate status` 显示待执行不代表可以直接补跑全部历史迁移。应先核对真实结构并制定 baseline 或增量迁移方案；doctor 只报告状态，不擅自修库。

```bash
docker compose up -d
pnpm dev
```

`pnpm dev:api` 使用 SWC watch 监督器。它遵守 API 本地 `.env` 和进程中的 `API_PORT`，默认端口 3001、堆上限 2048 MB；可用 `API_DEV_HEAP_MB` 设置堆上限。通过操作系统 IPC 锁防止同一仓库开启两个监督器，进程异常结束后 Windows/Linux 自动释放锁。端口被其他服务占用时明确退出，不按端口强杀未知进程。退出时仅结束自己创建的子进程树；连续异常退出最多重试 8 次，带 1–5 秒退避。非 Windows/Linux 平台使用 Unix socket，若系统异常留下 socket，需要先核对进程再人工清理。

`pnpm dev:raw` 在 API 子包中仍保留原始 Nest watch 入口，供需要手工控制的开发者使用，不提供监督器锁。

## 统一构建与健康检查

```bash
pnpm --filter @linkfox/api build
pnpm --filter @linkfox/api start
```

API 标准构建现在使用 Nest CLI 的 SWC builder，并执行 TypeScript 检查。`tsconfig.build.json` 明确 `src` 为源根、排除测试与种子脚本；生产入口固定为 `dist/main.js`。开发 watch、标准 build、start 和 Docker 使用同一布局，避免原先 `dist/src/main.js` 与 SWC `dist/main.js` 不一致导致容器无法启动。启动脚本从自身位置解析入口和工作目录；缺少产物时给出明确构建指引。类型测试和 Prisma 种子脚本仍可通过原 tsconfig 独立检查。

健康检查使用 [ops/http-healthcheck.mjs](../ops/http-healthcheck.mjs)：

- `live` 必须收到 HTTP 成功及 `status: "live"`。
- `ready` 必须收到 HTTP 成功及 `ready: true`。
- `http` 仅检查 HTTP 成功，适合网页可达性。

API `/health/ready` 和汇总 `/health` 在依赖失败时返回 HTTP 503，正常为 200；响应继续保留 `ready` 和逐依赖状态。存储检查使用真实 `HeadBucket`，不再把可选对象查询吞掉的网络、鉴权或存储桶错误误判为就绪。部署凭据需具有该桶的检查权限（AWS S3 通常需要 `s3:ListBucket`）。数据库及存储探针各有 2.5 秒响应期限，同一进程合并未完成的同类探针；Prisma 查询无法直接取消，超时后保留并复用尚未结束的操作，避免健康检查继续堆积查询。存储请求收到同样的取消期限。公开响应只返回 `unavailable` / `timeout`，不返回数据库或存储的原始错误。

`/health/live` 始终独立于依赖探针，避免依赖故障触发无意义的重启风暴。API Dockerfile、生产 Compose 和 CI 启动等待仍同时校验 HTTP 状态与 JSON 内容，以兼容历史版本并防止误判。Next.js 容器显式监听 `0.0.0.0`，避免容器默认 `HOSTNAME` 导致回环探针或反向代理无法连接。

本地与 CI 共用 `pnpm test:infra`（基础设施、主密钥配置和启动入口检查）和 `pnpm test:web:contracts`（流协议、上下文显示、通知、画布和工作台持久化契约）。启动入口测试会从其他目录执行隔离副本，确认只加载该 API 目录的产物，不会误用当前目录的旧构建。浏览器契约检查放在单元测试阶段，构建失败也不会跳过；产物预算继续在生产构建后检查。CI 对每个任务设置总期限，并取消同分支过时运行，避免卡住的测试长期占用执行器。

API 收到 `SIGTERM` 或 `SIGINT` 后会合并重复信号，停止接收新请求及新的调度、图片和队列工作；已有 HTTP 请求最多等待 5 秒，超时关闭连接，使 Agent SSE 取消路径能够运行。并行等待各工作器收尾，其中 Eval 先于 Agent；即使某条收尾失败，也等待其他分支结束，再在数据库尚可用时持久化 scratchpad。Agent 收尾覆盖启动、终态消息、租约、任务和追踪写入，队列收尾包含尚未完成的心跳写入。然后调用 `app.close()` 执行模块销毁 hooks，最后 flush tracing。整个过程硬上限为 25 秒，正常结束退出 0，hook 失败或超过上限退出 1；不能把被硬上限中断的操作称为成功交付。容器的 30 秒 `stop_grace_period` 为这条路径预留余量。此路径用真实的小型 Nest 应用和假数据库验证了持久化、销毁及追踪的顺序，不会为测试启动真实模型或修改业务库。

## 可审查的生产参考栈

[ops/compose.production.yml](../ops/compose.production.yml) 与 [ops/.env.example](../ops/.env.example) 是独立、可移植的生产参考，不覆盖历史私有部署配置。它包含 PostgreSQL、MinIO、私有 bucket 初始化、API、Web 和仅显式启用的 maintenance profile。数据库、MinIO 不发布宿主端口；Web/API 仅绑定回环地址，供宿主 TLS 反向代理使用。服务日志限制为每份 10 MB、最多 3 份。对象存储公共域名应通过 TLS 反向代理提供；不要把管理控制台直接暴露到公网。

```bash
cp ops/.env.example .env.production
# 填写私有凭证和正式域名；DATABASE_URL 中的密码需 URL-encode。
docker compose --env-file .env.production -f ops/compose.production.yml config --quiet
docker compose --env-file .env.production -f ops/compose.production.yml build
docker compose --env-file .env.production -f ops/compose.production.yml up -d postgres minio minio-init
# 显式检查迁移历史，maintenance 默认只执行 status：
docker compose --env-file .env.production -f ops/compose.production.yml --profile maintenance run --rm maintenance
```

仅对新库或已核对 baseline 的数据库，在备份后显式运行迁移：

```bash
docker compose --env-file .env.production -f ops/compose.production.yml --profile maintenance run --rm maintenance node node_modules/prisma/build/index.js migrate deploy --schema prisma/schema.prisma
docker compose --env-file .env.production -f ops/compose.production.yml up -d api web
```

普通 API 启动绝不自动修改 schema。maintenance 镜像保留 Prisma CLI；普通运行镜像剥离开发依赖、使用非 root 用户。Web 通过容器内地址 `http://api:3001` 转发 `/api/v1`，浏览器生产请求保持相对路径。模型默认 mock；真实凭证通过网关管理页或服务端配置接入。生产模板透传网关允许来源、上下文窗口映射、运行时与 OpenTelemetry 设置，但不会探测或承诺任何供应商模型的实际兼容性。

该模板不提供自动 TLS、跨机 HA、数据库 PITR、对象存储异地备份或告警接收端。按业务负载设定资源限制、备份和恢复演练后再部署。MinIO 版本固定便于重现，供应链和许可仍需要持续更新审查；这不是将所有镜像永久冻结为安全版本的承诺。

## 开源依据与实际采用

查阅于 2026-11-11：

| 项目 | 使用方式 |
| --- | --- |
| [Docker Compose Specification](https://github.com/compose-spec/compose-spec/blob/main/05-services.md) | 使用 `service_healthy` / `service_completed_successfully` 的依赖顺序和显式 maintenance profile；不是只等待容器进程存在。 |
| [Nest CLI](https://github.com/nestjs/nest-cli) | 使用现有 CLI 的 SWC builder 与独立 TypeScript 检查，统一产物布局；没有复制未审查框架源码。 |
| [Prisma](https://github.com/prisma/prisma) | `migrate status` 做只读诊断，`migrate deploy` 作为独立、显式的部署动作。 |
| [OpenTelemetry JS](https://github.com/open-telemetry/opentelemetry-js) | 沿用仓库已有埋点依赖，生产参考栈预留 OTLP endpoint，不另加未配置的监控后台。 |

## 本次验证

2026-11-11：基础设施专项 13 项通过，覆盖就绪返回 200 但 `ready:false`、秘密不泄露、迁移分类、离线不发起网络/数据库操作、配置优先级、端口占用不误杀、IPC 单监督器与输入校验。Nest CLI 在隔离 `apps/api/build/infrastructure-smoke` 目录真实构建通过，入口为 `main.js`，没有打包 `*.spec.js`；未覆盖正在运行的 `dist`。

开发 Compose 和生产参考 Compose 的 `config --quiet` 均通过。只读 doctor 实测 API live/ready、Web 登录页、PostgreSQL 与 MinIO 可达；它也如实标出本地加密主密钥未配置、Redis 未启动以及尚未 baseline 的迁移历史。未改变真实数据库、未重启服务、未调用付费模型。本机 Docker Engine 未运行，因此只完成 Compose 静态检查与本地隔离编译，没有宣称实际生产镜像构建或端到端容器验收通过。
