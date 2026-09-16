# @neptune-ai/sdk

TypeScript client for the Neptune API. This package is part of this repository and is **not published to npm**. Do not use `npm install @neptune-ai/sdk` until a release is published.

## Local setup

From the repository root, install dependencies and build the workspace package:

```bash
pnpm install --frozen-lockfile
pnpm --filter @neptune-ai/sdk build
```

Workspace consumers declare `"@neptune-ai/sdk": "workspace:*"` in their `package.json`. The CLI and mobile app in this repository already do so.

## Quick start

```ts
import { NeptuneClient } from '@neptune-ai/sdk';

const client = new NeptuneClient({ apiUrl: 'http://localhost:3001' });
await client.login('me@example.com', 'password');

for await (const event of client.chat('帮我做无线耳机选品')) {
  if (event.type === 'text_delta') process.stdout.write(event.delta ?? '');
}

const balance = await client.balance();
console.log(balance.credits);
```

You can also pass a valid login-session JWT as `accessToken` to the constructor. `NeptuneClient` currently sends JWT Bearer authentication to ordinary API routes; it does **not** accept personal access tokens (`npat_...`). For server-to-server PAT requests, use `POST /api/v1/a2a/messages` with `Authorization: Token <PAT>` and the `agent:converse` scope. See the [A2A controller](../../apps/api/src/modules/a2a/a2a-message.controller.ts) and [SDK source](src/index.ts) for the current contract.

The CLI source is in `packages/cli`; it is also a local workspace package, not an npm-published command.
