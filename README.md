# Cross-border AI Workbench

[Developed with Codex: engineering case study](CODEX_BUILD_CASE_STUDY.md)

A self-hostable workspace for cross-border commerce operations. It combines an agent chat, image studio, product research, listing tools, workflows and an API in a pnpm monorepo. The UI currently uses the working name **Neptune.AI**; this repository is not affiliated with LinkFox or the separate neptune.ai service.

This is an application source release, not a managed service. The default `mock` providers make the interface explorable, but do **not** return live market research or paid AI output. Real external data, billing and publishing require your own provider accounts and configuration. Do not use the sample credentials outside a local development machine.

## What is included

| Area | Location | Status / external dependency |
| --- | --- | --- |
| Web application | `apps/web` | Next.js 15; login, workspace, studio, research and administration screens |
| API and database | `apps/api` | NestJS, Prisma, PostgreSQL; REST/Swagger and service modules |
| Shared types | `packages/shared` | TypeScript workspace package |
| Agent Harness | `packages/agent-harness` | Multi-model turn execution, tool dispatch and shared budgets. [Architecture and integration guide](docs/workstation/agent-harness.md) |
| SDK and CLI | `packages/sdk`, `packages/cli` | Source packages; this repository does not publish them to npm |
| Mobile and desktop | `apps/mobile`, `apps/desktop` | Separate clients; not part of the default two-service startup |
| Browser extension | `apps/extension` | Separate browser client; build and load manually |
| Browser tests | `e2e` | Playwright flows requiring a running API, web app and dependencies |

The API uses Redis and S3-compatible object storage. Image generation can use a mock provider or configured providers such as DashScope/Kie; agent chat defaults to a mock runtime and can use an Anthropic-compatible endpoint. Web search defaults to `mock`, which returns no live results. Amazon SP-API, TikTok, Keepa, Apify, Stripe and other third-party integrations require credentials, account approval and often additional configuration. A screen or endpoint existing does not imply an integration is live. Check the relevant module before relying on it in production.

## Unified AI workstation

The signed-in home is `/workstation`. `/connections` manages multiple tenant-scoped model gateways with model discovery, a real short-generation probe, encrypted server-side credentials and configuration export without secrets. Choose a connection and model in Agent chat to run a bounded tool loop through OpenAI Chat Completions, OpenAI Responses or Anthropic Messages. Explicit connection failures never fall back to a different provider or demo runtime. Native Gemini endpoints need a compatible gateway adapter; the Gemini OpenAI-compatible endpoint can use the existing transport.

The extension catalog records verified revisions and licenses for Magpie, Sub2API, CC Switch, Codex++, ChatGraph and GenScape WebMCP. Each remains an independently configured service or desktop tool. The ChatGraph adapter converts your own conversations into source-linked knowledge graph projects; local project export works without an external model. Studio DAG projects support account-scoped local recovery, task-linked cloud revisions and JSON import/export. Media tools and advanced platform subagents retain their separate service configuration; gateway runs do not expose global-provider subagents.

The product delivery workspace connects SKU facts and source assets to confirmed task plans, real Agent runs, immutable artifact revisions, human review and authenticated export. A LinkFox official product-suite adapter and a configurable published Miaoda HTTP-app bridge are included; both require your own configuration and were contract-tested without paid vendor calls. Store publishing remains validation/export only, and Listing finalization is local. See the [delivery workspace guide](docs/workstation/delivery-workspace.md) for the exact contracts, test commands and remaining operational limits.

Read the [workstation setup and integration guide](docs/workstation/README.md) for service addresses, local-origin allowlists, master-key setup, source locks, license boundaries and verified limitations. No third-party desktop authentication files are imported automatically.

Each gateway model now has its own tool/vision capabilities, context window, output budget and optional reasoning settings. Tool verification tests both the model's call and its continuation after receiving a tool result; provider declarations and successful verification are displayed separately. See [model compatibility](docs/model-gateway-capabilities.md).

Bailian connections can enrich their model list from the provider's same-origin native catalog, including independent input limits. Thinking controls remain explicit per-model settings. See [Bailian setup and discovery](docs/dashscope-model-discovery.md) and the [live model acceptance record](docs/testing/2026-11-11-bailian-live.md), which preserves both successful runs and observed limitations.

The [Skills catalog](docs/skills-engineering.md) provides reviewed input contracts, versioned instructions, dependency checks and setup links for 13 active skills, including six commerce workflows. `/information` accepts RSS, Atom, JSON Feed and public media/link URLs; administrators preview a source before saving it to the workspace's opening briefing. See the [platform design and acceptance record](docs/workstation-platform-design.md).

For local diagnostics, run `node ops/doctor.mjs`. Initialize gateway credential encryption with `node ops/configure-model-key.mjs --check` and then `node ops/configure-model-key.mjs` when needed. The script checks existing encrypted data before creating a stable, ignored `.env.gateway` file. Production Compose, startup, health checks and migration practices are documented in [infrastructure operations](docs/infrastructure-operations.md).

See the [request lifecycle acceptance record](docs/testing/2026-11-11-engineering-lifecycle.md) for Agent cancellation, connection cleanup, login refresh recovery, authenticated storage readiness and reproducible engineering checks.

The [two-hour engineering acceptance record](docs/testing/2026-11-11-two-hour-engineering.md) extends this with bounded PostgreSQL claims, transactional campaigns, owned PDF ingestion, private memory, explicit-model evaluation and frontend request isolation. The [knowledge retrieval guide](docs/knowledge-retrieval.md) and [evaluation guide](docs/evaluation-engineering.md) distinguish tested behavior from remaining provider and production limits.

## Local setup

Requirements: Node.js 22.12 or newer, pnpm 9.12.0 (the workspace-pinned version), Docker Engine/Compose and free local ports 3000, 3001, 5432, 6379, 9000 and 9001. Commands below run from the repository root; Docker Desktop must be running. The sample Compose file is for **local development only**.

```bash
corepack enable
corepack prepare pnpm@9.12.0 --activate
docker compose up -d
pnpm install --frozen-lockfile
```

Copy the sample API configuration, then change `JWT_SECRET` to a random value of at least 16 characters. The sample database and MinIO credentials match the local Compose stack.

```bash
cp .env.example apps/api/.env
pnpm db:generate
pnpm db:migrate
pnpm db:seed
pnpm dev
```

On PowerShell use `Copy-Item .env.example apps/api/.env` instead of `cp`. `apps/api/.env` is deliberately excluded from Git and Docker build contexts. Set `NEXT_PUBLIC_API_URL` before building the web app if its API is not at `http://localhost:3001`.

- Web: http://localhost:3000
- API live check: http://localhost:3001/api/v1/health/live
- Swagger: http://localhost:3001/api/docs
- MinIO console: http://localhost:9001

The default `pnpm dev` starts the API and web app. `pnpm dev:api` and `pnpm dev:web` start them separately. Create a user through the registration screen; the default AI/search configuration is intentionally mocked. To stop local services, stop the dev processes and run `docker compose down` (without `-v` if you want to keep database and object-store data).

For the optional mobile client, build the SDK first and follow [apps/mobile/README.md](apps/mobile/README.md); a phone needs a reachable LAN API address instead of `localhost`. Desktop builds require the Tauri toolchain, and the browser extension is built separately with `pnpm --filter @linkfox/extension build`. These clients are not required for the default local setup.

## Configure real services

Edit `apps/api/.env` for your own accounts. The following switches are optional for local exploration:

| Capability | Configuration | Without credentials |
| --- | --- | --- |
| Agent chat | `AGENT_RUNTIME=anthropic`, `ANTHROPIC_API_KEY`; optionally `ANTHROPIC_BASE_URL` and model override | Mock runtime |
| Image/video | `IMAGE_PROVIDER` and the chosen provider's API key/model settings | Mock provider |
| Web search | `WEB_SEARCH_PROVIDER` and matching provider key | No real search results |
| Object storage | `S3_*`; local MinIO is configured by the example | Uploads need a reachable bucket |
| Commerce/payment | Provider-specific Amazon, TikTok, Keepa, Apify or Stripe credentials | Do not assume live external data or payments |

Never commit an `.env`, production export, account data or provider token. Use per-environment secrets management in deployment. Production hosting, TLS, origin policy, migrations, backups and third-party permissions are the operator's responsibility; the historical deployment scripts are not part of this source release.
Production startup also requires a persistent `BYOK_MASTER_KEY` for encrypted provider keys. Generate a 32-byte random value as 64 hex characters and keep it in a secrets manager; rotating it without re-encrypting stored keys makes those keys unreadable.

The API Dockerfile builds a production runtime image, but that image does not include pnpm or the Prisma CLI. Run `prisma migrate deploy` as a separate deployment job with the same schema and migration files before starting a new API release. The default Compose stack is for local dependencies. `ops/compose.production.yml` provides a separate deployment stack and explicit maintenance profile; TLS, secret management, backups and migration baseline review still require deployment-specific setup.

## Architecture and checks

```text
apps/web  ->  apps/api  ->  PostgreSQL (Prisma)
                       ->  Redis
                       ->  S3-compatible storage
                       ->  optional external AI/search/commerce APIs
packages/shared supplies cross-app types; e2e exercises running services.
```

```bash
pnpm --filter @linkfox/api exec tsc --noEmit
pnpm --filter @linkfox/web exec tsc --noEmit
pnpm --filter @linkfox/api test
pnpm test:infra
pnpm test:web:contracts
pnpm --filter @linkfox/api build
pnpm --filter @linkfox/web build
pnpm --filter @neptune-ai/sdk build
pnpm --filter @neptune-ai/cli build
pnpm --filter @neptune-ai/mobile exec expo install --check
pnpm --filter @neptune-ai/mobile exec tsc --noEmit
```

The billing integration test needs a migrated PostgreSQL database; CI provisions one. For local Playwright tests, prepare the same dependencies and install browsers with `pnpm test:e2e:install`, then run `pnpm test:e2e`. Test results and coverage are evidence for specific flows, not a guarantee that every integration is complete or defect-free.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) for change and test expectations and [SECURITY.md](SECURITY.md) for private vulnerability reporting. This project is released under the [MIT License](LICENSE). Product names and external services remain the property of their respective owners; this license does not grant rights to third-party trademarks or data.
