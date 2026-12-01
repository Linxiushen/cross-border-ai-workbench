# Browser regression tests

This suite covers authentication, tenant/admin access, chat, the opportunity
wizard, Listing Studio, billing catalog rendering, and PDF export. It creates
test users and records in the API database. Generated account emails begin with
`qa-e2e-`.

## Run against an isolated API

Use a separate test database, Redis namespace/database, and object-storage
bucket. Start that API with `NODE_ENV=test`, `AGENT_RUNTIME=mock`, and
`IMAGE_PROVIDER=mock`, without production model/data-provider credentials. The
normal deployment's registration limit is intentionally too small for this
suite; leave its configuration unchanged.

The web server can stay on its existing port. For example, in PowerShell:

```powershell
$env:WEB_BASE_URL = 'http://localhost:3000'
$env:API_BASE_URL = 'http://localhost:3012'
$env:E2E_BROWSER_API_BASE_URL = 'http://localhost:3001'
$env:E2E_ALLOW_MODEL_GENERATION = '1'
$env:E2E_BROWSER_CHANNEL = 'msedge' # Optional; otherwise install bundled Chromium.
pnpm --filter @linkfox/e2e test
```

`E2E_BROWSER_API_BASE_URL` is the public API origin compiled into the web build.
The automatic Playwright fixture redirects browser API requests from that
origin and same-origin `/api/v1` requests to `API_BASE_URL`; direct API
assertions already use `API_BASE_URL`. This lets the
suite test an existing web build without changing its deployment configuration.

The administrator tests use `E2E_ADMIN_EMAIL` and `E2E_ADMIN_PASSWORD` overrides,
or the repository's CI seed account. Register that account in the isolated API
and include its email in that API's `ADMIN_EMAILS` configuration. Missing seed
credentials skip the two positive administrator tests with an explicit reason.

## What a passing result means

- Authentication, draft persistence, tenant access, and admin checks use the
  actual local API and database.
- Agent generation uses the isolated API's mock runtime. It verifies streaming,
  tool rendering, conversation persistence, and orchestration, not real model
  quality or a production model connection.
- The three-tool listing flow deliberately has no real listing model. It must
  report two completed steps and an explicit partial failure. Complete success
  and accurate output summaries are covered by stubbed API unit tests.
- Opportunity creation starts a background pipeline. Creation/detail/access
  tests do not certify that real marketplace research completed successfully.
- PDF export uses deliberately mocked identity, report, and conversation/forks
  fixtures, real browser rendering, and the actual PDF download path, including
  a mobile menu fit check. Every browser API request is handled explicitly;
  unexpected requests are blocked and fail the test. It needs no running API.
- Billing checks only render the catalog; they do not submit a payment.

The eight tests that can start model/background work require the explicit
`E2E_ALLOW_MODEL_GENERATION=1` opt-in. That opt-in rejects non-loopback web/API
targets. CI sets it explicitly for its isolated mock API. It is not evidence
that the target API is configured safely: the isolated setup above is required.

The ignored standalone scripts `smoke.mjs` and `chat-render.mjs` are not part of
this suite and are not run by `pnpm test:e2e`.
