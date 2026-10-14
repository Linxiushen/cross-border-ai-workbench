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
| SDK and CLI | `packages/sdk`, `packages/cli` | Source packages; this repository does not publish them to npm |
| Mobile and desktop | `apps/mobile`, `apps/desktop` | Separate clients; not part of the default two-service startup |
| Browser extension | `apps/extension` | Separate browser client; build and load manually |
| Browser tests | `e2e` | Playwright flows requiring a running API, web app and dependencies |

The API uses Redis and S3-compatible object storage. Image generation can use a mock provider or configured providers such as DashScope/Kie; agent chat defaults to a mock runtime and can use an Anthropic-compatible endpoint. Web search defaults to `mock`, which returns no live results. Amazon SP-API, TikTok, Keepa, Apify, Stripe and other third-party integrations require credentials, account approval and often additional configuration. A screen or endpoint existing does not imply an integration is live. Check the relevant module before relying on it in production.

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

The API Dockerfile builds a production runtime image, but that image does not include pnpm or the Prisma CLI. Run `prisma migrate deploy` as a separate deployment job with the same schema and migration files before starting a new API release. The included Compose stack is for local dependencies, not a production orchestration or backup plan.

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
