# Agent evaluation: execution guarantees and limits

`POST /eval/run` requires an authenticated user, `datasetId` and an explicit
`connectionId`. `modelId` is optional; omitting it uses that connection's resolved
default model. The server resolves the connection inside the authenticated
tenant before creating a run, records the resolved model and verifies the
runtime's `model_resolved` event. It does not fall back to process-wide model
credentials. Dataset listing and regression comparisons preserve tenant access
rules, including public datasets whose run results still belong to a tenant.

## Safe evaluation tools

Evaluation grants only these reviewed local calculation or rule tools:

- `fba_profit_calculator`, `breakeven_acos`, `inventory_reorder_point`
- `ppc_bid_calculator`, `tacos_analyzer`, `breakeven_units`, `coupon_promo_roi`
- `profit_margin_waterfall`, `dimensional_weight_calculator`, `roi_payback_calculator`
- `restricted_words_checker`

The grant is constructed by the server and enforced by the gateway runtime both
when exposing definitions and before tool dispatch. A request body cannot supply
or expand it. External MCP, memory writes, media generation, web search, nested
model tools and delegation are excluded. Evaluation does not approve an operation
automatically. Use an interactive Agent conversation for operations needing an
approval decision. Local tools can still use the platform's normal credit
accounting; the selected evaluation model is also subject to its configured
provider's billing.

The `local-calculations-v1` built-in dataset is suitable for this scope. Older
datasets that require image generation, memory writes or delegation retain those
assertions and will fail when the required tool is unavailable. Their results
must not be described as proof those operations were exercised. No existing
dataset is rewritten silently.

## Completion, interruption and scoring

A passing case requires an attested selected model, a successful `end_turn`
terminal event and all its deterministic assertions. Provider errors, missing
terminal events, model mismatches, failed tools and timeouts receive score zero,
even if the case has no assertions. `message_revise` discards superseded answer
text before evaluating the final answer. Raw upstream exception and tool error
bodies are not saved in the evaluation result.

Each case gets a separate archived conversation. Cases run sequentially with
bounded output and datasets are validated on both creation and execution,
including rows stored by older versions. Ordinary assertion failures preserve a
completed `done` run with partial scores; execution failures make the run
`failed`. `rubric` is retained as descriptive metadata. There is currently no
LLM-as-judge implementation and no inferred quality score.

Configuration uses finite, bounded integers:

| Variable | Default | Allowed range |
| --- | ---: | ---: |
| `EVAL_CASE_TIMEOUT_MS` | 120000 | 1000–300000 |
| `EVAL_RUN_TIMEOUT_MS` | 900000 | 1000–3600000 |
| `EVAL_MAX_CASES` | 100 | 1–200 |

Client disconnect, run deadline and service shutdown stop further model cases
and unsubscribe the current case. Pending database mutations are awaited so a
late-created run can receive a failed terminal report. Once a successful report
save starts, it is allowed to finish if the client disconnects. These budgets
bound execution; they cannot interrupt a database mutation that the database
driver itself has not completed.

Call `await app.get(EvalService).stopAndDrain()` before draining AgentService and
closing Prisma. It rejects new runs, aborts active cases and waits for their
terminal report writes. Repeated calls share the same drain promise.

When a process crashes, `finally` cannot run. Tenant-scoped run reads reconcile
`running` rows older than the hard maximum run duration plus one minute to
`failed`. This is read-time reconciliation, not a background scheduler. A
database outage can still prevent immediate persistence; the service reports
that failure and retries a failed terminal write without claiming durability.

## Verification

From `apps/api`, use the installed runtimes directly:

```powershell
node node_modules/vitest/vitest.mjs run src/modules/eval/eval-lifecycle.spec.ts src/modules/eval/eval-isolation.spec.ts src/modules/eval/eval.controller.spec.ts src/modules/eval/eval-gateway.integration.spec.ts src/modules/agent/agent.service.spec.ts src/modules/agent/runtime/gateway-agent.runtime.spec.ts
node node_modules/typescript/bin/tsc --noEmit
```

The tests cover identity isolation, explicit model resolution, unsafe tool
requests, provider and tool errors, synchronous cancellation, case/run deadlines,
shutdown during run creation, persistence races, output limits and stale-row
reconciliation. They do not invoke a paid model or write to a real database.

Seven local HTTP integration cases pass through the real gateway resolver,
transport, Agent runtime, tool dispatcher and local ACOS calculator. All three
supported protocols confirm the selected model and the calculated 30% result.
All three also reject a model-requested `memory_save` before dispatch, avoid
approval creation and save a failed evaluation. A genuine HTTP 503 with no case
assertions scores zero without saving its private error body. Database and
provider responses in these Eval tests remain fixtures; the run persistence
boundary is verified with spies rather than real database writes.

Separate infrastructure acceptance on 2026-11-11 used real local PostgreSQL to
verify concurrent knowledge publication and bounded queue claims. That test does
not establish real-database Eval persistence or paid model speed. Its reproducible
command, cleanup scope and observed results are documented in
[knowledge-retrieval.md](knowledge-retrieval.md). From the repository root:

```powershell
node ops/workstation/verify-engineering-local.mjs --run --build=apps/api/dist
```

This infrastructure command creates and cleans scoped test records and requires
the corresponding API build. The latest recorded run is
`.logs/engineering-two-hour-local.log`.
