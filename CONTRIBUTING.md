# Contributing

Thanks for helping improve the project. The default development workflow runs the API and web app; the desktop, mobile, extension, SDK, and CLI packages have their own workflows.

## Prerequisites

- Node.js 22.12 or newer and pnpm 9.12.0 (`corepack enable` and `corepack prepare pnpm@9.12.0 --activate`)
- Docker Desktop with the Linux engine running, or a compatible Docker Engine with Compose

## Local setup

From the repository root:

```sh
pnpm install --frozen-lockfile
docker compose up -d
cp .env.example apps/api/.env
pnpm db:generate
pnpm db:migrate
pnpm db:seed
pnpm dev
```

On PowerShell, use `Copy-Item .env.example apps/api/.env` instead of `cp`. The API reads `apps/api/.env` when launched through pnpm. The example uses mock AI providers and local-only development credentials. The `minio-init` container creates the `linkfox-assets` bucket; `docker compose logs minio-init` shows whether initialization succeeded. The web app is at http://localhost:3000, the API at http://localhost:3001, and Swagger at http://localhost:3001/api/docs.

`pnpm db:migrate` applies the checked-in migrations without creating a new one. When intentionally changing the Prisma schema, use `pnpm db:migrate:dev` to generate and review a migration. Never edit an already-applied migration.

## Checks

```sh
pnpm db:generate
pnpm lint
pnpm --filter @linkfox/api test
pnpm build
pnpm --filter @neptune-ai/sdk build
pnpm --filter @neptune-ai/cli build
pnpm --filter @neptune-ai/mobile exec tsc --noEmit
```

`pnpm lint` currently runs non-mutating TypeScript checks for the API and web app; a shared ESLint ruleset is not yet configured.

The end-to-end suite additionally needs running services and a Playwright browser (`pnpm test:e2e:install`, then `pnpm test:e2e`). For scoped changes, run the affected checks first and describe any broader checks you could not run in the pull request.

## Pull requests

- Open an issue first for a significant behavior or architecture change.
- Keep changes focused, include tests for behavior changes, and update documentation when setup or user-facing behavior changes.
- Explain the problem, solution, verification, and any migration or configuration impact in the pull request.
- Do not commit `.env` files, credentials, local logs, database dumps, generated builds, or user data. Use placeholder values in examples and redact sensitive material from screenshots and test output.
- Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md), not in a public issue.
