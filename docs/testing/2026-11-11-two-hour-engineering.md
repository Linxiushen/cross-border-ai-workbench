# 两小时工程优化与验收 — 2026-11-11

本轮覆盖 Agent 上下文和取消、三协议模型适配、任务调度、队列并发、知识库、
邮件事务、租户隔离、前端异步状态、构建与 CI。后端最终回归为 148 个文件、
1,945 项通过，18 项条件跳过；Web 契约 88 项通过；基础设施和启动检查 23 项通过；真实本地
PostgreSQL/MinIO 与部署后 15 项 HTTP 检查通过。前端壳层补丁、桌面/手机交互、
生产构建与 94 个页面包体预算均通过；已应用到本地 3000/3001 服务。

这里区分了模拟供应商协议、真实本地基础设施和历史供应商实测，后文列明剩余
生产限制。本轮未改动业务账号、密码或数据库结构，测试临时数据已按随机范围清理。

Status: completed for this local engineering pass. This document records the
current working tree, including earlier authorized changes; no remote publication
or database migration is implied.

Minimum work window: 2026-11-11 07:15:52–09:15:52 UTC (15:15:52–17:15:52 Asia/Shanghai).
Final runtime verification: 2026-11-11 09:32:31 UTC / 17:32:31 Asia/Shanghai.
Elapsed work window: 2 hours, 16 minutes, 39 seconds.

## Agent, model and knowledge execution

- Context budgets reserve space for the complete tool-result batch before
  approval or external execution; small remaining windows reject work early.
- Gateway Anthropic thinking/signature/redacted blocks are bounded and replayed
  internally for valid tool continuations. They are not streamed or persisted as
  private reasoning. Local HTTP tool continuations exercise all three protocols.
- Structured calls can use explicit tenant-owned `connectionId` / `modelId`
  through Chat Completions, Responses, or Anthropic Messages. Missing/disabled/
  foreign connections and unsupported tool output do not fall back to global
  credentials. Cancellation reaches provider I/O and prevents another retry.
- Workflow definitions may set `modelConnection: { connectionId, modelId? }`;
  intelligent nodes can override it with the same two parameters. Switching a
  connection does not inherit the previous connection's model alias. The action
  catalog exposes these options to the builder.
- Knowledge enhancements inherit tenant, user, model and cancellation context.
  Empty indexes skip model and embedding calls. Mutable knowledge results no
  longer use a ten-minute tool cache; ready-document and tag filters apply to
  candidate queries. Documents remain tenant-shared by design.
- Private user memory is scoped by tenant **and user** across MCP, REST and
  GraphQL. Memory writes recheck cancellation and run ownership after embedding.
- Missing provenance is `unknown`; execution success does not prove real data.
  Versioned cache entries retain source metadata and original freshness.

## Work scheduling and shutdown

- Scheduled occurrences use conditional database claims; malformed cron rows are
  isolated, per-process active jobs are bounded, and execution deadlines cancel
  subscriptions. Error/timeout notifications no longer say “completed”.
- Queue claims use a `MATERIALIZED` candidate CTE, available worker capacity,
  nonoverlapping polls, renewable locks and ownership/attempt predicates for all
  completion transitions. The candidate set cannot be reevaluated by a nested
  query plan and exceed the intended claim limit. Replay is atomic. A completion-
  persistence error does not replay a successful handler. PostgreSQL 12+ is
  required for this syntax; the project uses PostgreSQL 16.
- Agent shutdown drains setup, terminal message persistence, task/lease cleanup
  and trace writes before Prisma closes. Scheduled and image dispatchers stop
  producing new work and drain existing persistence. Late image claims are
  returned without submitting a paid provider request.
- Workflow attempt deadlines cover ordinary actions and complete map/loop
  execution. Timer cleanup and signal propagation prevent timed-out sleeps,
  model calls, HTTP requests and tool chains from continuing their next step.
- Event waits subscribe before querying persistence, poll without overlap for
  other API instances, observe run-wide cancel regardless of event key, and do
  not revive a finalized run.
- Shutdown waits for all peer drains even if one rejects, then persists
  scratchpads before closing Prisma. Evaluation drains before Agent execution;
  queue shutdown is idempotent and waits for in-flight heartbeat writes.

## Email, ingestion and evaluation

- Campaign launch conditionally claims the exact campaign version, creates its
  audience and enqueues durable jobs in one transaction. Concurrent launch has
  one winner; enqueue failure rolls everything back. Resume retains the audience.
- Missing email configuration rejects launch. Each recipient has a conditional
  delivery claim and a stable provider idempotency key. Duplicate batches do not
  resend successful recipients; uncertain provider/persistence outcomes are not
  silently retried. Pauses and subscription changes are checked before each
  recipient. Template variables are HTML-escaped.
- Unsubscribe changes the contact and delivery record in one transaction and
  rejects missing/failed writes. Campaign aggregates preserve sent/open/click
  timestamps after unsubscribe, and recomputation takes a campaign row lock
  before all aggregate reads/writes so an older snapshot cannot overwrite newer
  counters. A real PostgreSQL regression failed against the previous compiled
  version before the fix; final verification uses the new build.
- Ingestion validates input and atomically creates the job and durable queue
  record. Retries use one stable document ID. Public URL downloads recheck DNS
  and redirects; PDF input must reference a tenant-owned confirmed upload, use
  the configured bucket and upload key, and pass MIME, size and PDF magic checks.
  Bucket reads use the SDK with streaming byte limits and cancellation.
- Knowledge publication locks the document row and replaces chunks atomically.
  Ready retries skip embedding; failed retries can recover without duplicate
  chunks. Invalid vectors and more than 200 chunks reject explicitly. Deleting a
  document during embedding does not recreate it afterward.
- Evaluation requires an explicit owned model connection and verifies the
  selected model. Case/run deadlines cancel execution; missing completion,
  provider errors and disallowed tools cannot produce a successful score. Its
  server-owned tool allowlist permits local calculations, not memory or media
  side effects. A safe `local-calculations-v1` dataset is available.

## Network, files and permissions

- Public content downloads use DNS-pinned HTTP transport. Every allowed content
  redirect is checked again; cross-origin credentials are dropped, signed query
  encoding is preserved, and byte limits apply while streaming.
- Storage mirroring bounds download/upload with one deadline and a hard size
  ceiling. Presigned uploads bind declared content length/type. Confirmation
  checks actual object metadata and tenant ownership; multipart limits are
  verified through real Nest HTTP requests.
- Both outgoing webhook implementations use public-only pinned transport,
  bounded diagnostic previews and stable delivery identifiers. Network failures
  are persisted as failed attempts. Successful headers remain successful when
  the optional body is unreadable, avoiding an unnecessary duplicate POST.
- Search cache entries are bounded, cloned and fenced against provider changes.
  Search/page cancellation is propagated; private URLs and unbounded chunked
  pages are blocked by the shared transport and byte reader.
- Workflow, guardrail, prompt-pool, contact and campaign controllers explicitly
  map allowed fields; request bodies cannot override authenticated identities.
  Contact import also preserves its batch tenant. Email template/segment
  references and evaluation datasets/results are tenant-scoped.
- Tenant SSO writes require owner/admin membership, cannot overwrite another
  tenant's email domain, and never return client secrets. OIDC discovery, token
  and JWKS fetches use bounded public transport; configuration caches are bounded
  and secret rotation changes the cache key.
- Compliance retention and DSAR validate tenant isolation and input bounds;
  all destructive-path tests use mocks, never live deletion/anonymization.
- Billing/audit cursors, audit explorer IDs and queue replay IDs validate positive
  PostgreSQL bigint bounds without JavaScript number precision loss. Invalid or
  overflowing values return 400 before reaching the database.
- The SSH/BYOK secret box refuses its known development fallback in production.
  Existing key precedence is preserved; no keys or encrypted records are rotated.

## Frontend reliability

- Shared polling is single-flight, pauses while hidden/offline, and fences stale
  callbacks. Feature flags use account-scoped hashed cache identifiers and clear
  or fence data on account changes; raw authentication data is not persisted in
  flag cache keys.
- Search and Profit Pulse abort superseded requests, gate state/finally updates
  and use shared authentication refresh. Refresh errors preserve valid financial
  rows and show a retryable error.
- Opportunity scan SSE/fallback cleanup covers every branch; fallback polling
  does not overlap or survive unmount. Detail reads are latest-only.
- Workflow validation clears old debounce/request state immediately. Save
  validates exactly the captured draft before mutation and cannot race edits.
- SLO/Observability retain last good panels during failures and fence range
  changes. API Docs reports failure instead of inventing an empty OpenAPI spec.
- Evaluation polls are abortable and preserve terminal state. Email pages show
  actual server failures instead of reporting unimplemented test/resend success.
- All Amazon tabs fence reads and mutation results to the selected account.
  Knowledge upload follows intent, signed PUT, confirmation and ingestion;
  independent upload, job, search and delete errors remain visible and retryable.
- Shell identity and balance reads are independent. A transient balance/network
  failure preserves credentials and the previous balance, with a retry control;
  only confirmed credential loss redirects to login. Late callbacks after shell
  cleanup are fenced. Desktop/mobile notification widgets mount by actual
  viewport state rather than CSS hiding two active subscriptions.

## Verification evidence

- API: 148 test files passed, 1,945 tests passed and 18 conditional skips in the
  final 17:01 full run, including the final email follow-up.
- Isolated API stage built 593 files with type checking and zero TypeScript
  issues. It was deployed to port 3001 after checking there was no active Agent,
  image, workflow, ingestion or campaign work. The previous build is retained at
  `apps/api/build/before-two-hour-20261111-1646`. After the final email fixes, a
  second typed build and real PostgreSQL/S3 run passed; that build was deployed
  after checking all active-work counts were zero. Its immediate predecessor is
  retained at `apps/api/build/before-two-hour-final-20261111-1704`.
- Real local PostgreSQL: two workers processed 12 scoped jobs within concurrency
  4; normal deliveries were unique, stale ownership was fenced, and concurrent
  replay had one winner. Real MinIO accepted matching signed uploads and rejected
  mismatched MIME/size. The harness cleaned up only its random scoped rows/object.
- The same real PostgreSQL run checked a 100-job backlog with five concurrent
  claims of two jobs each: exactly ten unique claims. It also covered atomic
  campaign launch/enqueue rollback, duplicate email batches, concurrent knowledge
  publication, ready retry and failed embedding recovery. Email delivery and
  embeddings were local fixtures, with zero external provider calls.
- Reproducible harness: `node ops/workstation/verify-engineering-local.mjs --run
  --build=apps/api/dist` (requires a current API build, loopback DB and S3).
- Deployed HTTP: 15 checks passed, including actual health JSON contracts,
  authenticated list responses, unauthenticated rejection, bigint input bounds,
  private URL/unowned PDF rejection and missing evaluation connection. The test
  used an ephemeral local JWT; password login was not verified and no account or
  password was changed. The JWT was not saved or printed.
- Infrastructure/startup: 23 Node tests passed. Startup tests execute a copied
  launcher in an isolated directory, proving it selects its own build and refuses
  an unrelated checkout's stale build. The offline doctor reported 12 pass,
  zero warnings and zero failures for current development configuration.
- Web contracts: 88 tests passed, including valid-session retention after a
  balance failure and a single sign-out after confirmed credential loss.
- The final Web production build in `.next-platform-check` passed for 82 generated
  pages and 94 public route budgets, with 122 unique chunks and zero routes over
  budget. `/studio/native` is 214.9/215.0 KiB gzip after loading its asset panel
  on demand; `/chat` is 254.0/255.0 KiB. Existing thresholds were not increased.
- Isolated mocked browser smoke passed 12 route/viewport scenarios across
  Knowledge, Amazon, Email, Eval, native Studio and Skills at 1440×900 and
  390×844. There were no console/page errors, failed responses, blank pages or
  horizontal overflow. It exercised PDF selection and failure display, paused/
  failed email controls, lazy Studio assets and a rendered mocked skill result.
  Visual review found a sidebar footer hit-target overlap and duplicate hidden
  notification subscriptions. The shell patch uses a bounded grid/scroll region,
  makes the active route visible, and mounts one viewport-specific notification
  widget. Type checking, 88 contracts and the rebuilt route budgets passed;
  focused browser follow-up passed against the 17:19:48 build, served separately
  on loopback port 3011. The verified build now serves port 3000.
- Focused shell smoke: a mocked balance 503 retained the access token and current
  route, displayed retry, and submitted a new read after retry. Desktop→mobile→
  desktop produced three notification starts and two ordered cancellations with
  `maxActive=1`. Expanded 244px and collapsed 80px sidebars passed hit-target
  checks. These were isolated browser tests, not real account mutations.
- CI now runs the real PostgreSQL/S3 harness after building the API and before
  starting the application, using only its isolated services. Workflow YAML and
  step ordering were validated locally. No remote CI run or publication was made.
- Docker contexts exclude API build backups and isolated `.next-*` verification
  outputs, preventing local acceptance artifacts from inflating image builds.

## Local runtime handoff

- Web: `http://localhost:3000`, production process 19828, serving the verified
  `apps/web/.next-platform-check` artifact. The final `/login` request and the
  artifact-specific build manifest both returned 200. Its authenticated UI smoke
  used an isolated mocked browser session; this does not verify a user's password.
- API: `http://localhost:3001/api/v1`, process 38616, serving `apps/api/dist`.
  Final readiness returned 200 with database and storage both ready.
- Old Web development processes and temporary verification servers on ports
  3002/3011 were stopped. Only ports 3000 and 3001 remained listening in the final
  check. Verification artifacts and previous API builds remain available locally.
- Generated Next.js configuration churn was restored; no isolated build's type
  directory is left in `tsconfig.json` or `next-env.d.ts`. Repository-wide
  `git -c core.autocrlf=false diff --check` passed.
- Test fixture cleanup was independently checked: zero engineering queue rows,
  fixture contacts or fixture knowledge documents remained.

For a later manual restart of this verified Web artifact, run from `apps/web`
after stopping its existing process:

```powershell
$env:LINKFOX_NEXT_DIST_DIR = '.next-platform-check'
node node_modules/next/dist/bin/next start -p 3000 -H 127.0.0.1
```

The corresponding API command, from `apps/api`, is `node scripts/start.mjs`.
These commands reuse the tested local builds; a normal fresh production build
can instead use the repository's standard build/start scripts and default dist
directories.

Local evidence is retained in ignored `.logs/engineering-two-hour-api-tests.log`,
`engineering-two-hour-web-contracts.log`, `engineering-two-hour-stage.log`,
`engineering-two-hour-local.log`, `engineering-two-hour-http.log` and
`engineering-two-hour-doctor-offline.log`. API runtime logs use
`engineering-two-hour-api-final.stdout.log` / `.stderr.log`. The new unsubscribe
regression's expected failure against the older build is separately recorded in
`engineering-two-hour-mail-before.log`; the final infrastructure log passes.

## Reproduce local checks

```powershell
corepack pnpm@9.12.0 test:infra
corepack pnpm@9.12.0 test:web:contracts
corepack pnpm@9.12.0 --filter @linkfox/api test
corepack pnpm@9.12.0 typecheck
node ops/doctor.mjs --offline
node ops/workstation/verify-engineering-local.mjs --run --build=apps/api/dist
```

The local infrastructure harness creates and cleans only randomly scoped fixture
rows and objects. It does not create business accounts, invoke paid providers,
apply migrations or reset the database. The HTTP harness accepts an explicit
`TEST_ACCESS_TOKEN`, or `TEST_EMAIL` and `TEST_PASSWORD`; run it as
`node ops/workstation/verify-engineering-http.mjs`. Never put credentials in a
committed script, command history example or report.

## Explicit limits

- Existing database migration-baseline drift is preserved; no reset, migration,
  `db push`, or regeneration of user data was performed.
- Conditional scheduling claims do not provide a durable per-occurrence outbox.
  A process crash after a claim can lose that occurrence. Generic queue handlers
  still need business idempotency for external effects after a crash.
- Cancellation cannot roll back an already committed database write or external
  side effect. Paid image requests are not automatically submitted again when
  their result is uncertain; durable recovery/reconciliation remains necessary.
- Upload metadata validation is not content magic-byte sniffing or malware scan.
- Knowledge PDF ingestion additionally checks PDF magic bytes, but its current
  text extractor supports only simple uncompressed text; it is not a full PDF
  parser or OCR engine. Knowledge embeddings remain `mock-bow-256` hash vectors,
  not a production semantic embedding API. Setting a model name does not install
  an unimplemented embedding provider.
- Email crash recovery can retain a `delivery_pending` marker after the provider
  accepted a request. Provider reconciliation/manual recovery is still required;
  avoiding an automatic resend does not prove exactly-once external delivery.
- The existing email schema has no `deliveredAt`: a delivery that was only marked
  delivered, with no later open/click evidence, cannot retain that historical
  delivery count after unsubscribe. Sent/open/click history is retained. This
  round does not add a schema migration to invent missing historical evidence.
- Legacy SSO administration and login use separate configuration stores, and
  legacy client-secret fields remain plaintext at rest. This round restricts
  access and network transport; it does not claim a unified encrypted SSO store.
- Protocol fixtures and local provider integration do not prove entitlement to
  every advertised upstream model. Earlier live Bailian findings remain in
  `2026-11-11-bailian-live.md`; no new paid calls are required by these tests.
- No claim is made that every bug is eliminated or that latency percentiles have
  improved without a measured load test.
