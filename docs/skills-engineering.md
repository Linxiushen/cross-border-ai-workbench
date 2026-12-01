# Skills engineering

LinkFox Skills are reviewed, versioned task contracts. A Skill combines task-specific instructions, a closed input schema, a bounded tool grant, runtime requirements, and provenance metadata. Skills do not install packages or execute code from their source URLs.

## Trust model

- The executable catalog lives in `apps/api/src/modules/skills/skill-catalog.ts` and is reviewed with the application.
- `sourceUrl` and `referenceUrls` are provenance only. The server never downloads or evaluates their content.
- A Skill can use only tools already registered by LinkFox or connected for the authenticated tenant. The selected Agent profile can further narrow that grant; a Skill can never broaden it.
- `toolRequirements` are hard readiness groups. Each group is an `anyOf` set, distinct from the larger `tools` allowlist.
- Inputs use an object schema with `additionalProperties: false`. The server rejects unknown fields, validates types and bounds, and renders accepted values as inert user data below the system instructions.
- Tenant credentials, connection identifiers, and executable remote content are never returned as Skill metadata.

This follows the discovery and progressive-disclosure principles in the [Agent Skills specification](https://agentskills.io/specification) while deliberately keeping installation outside the product boundary. Arbitrary URL-based Skill installation would turn documentation provenance into remote code execution and is not supported.

## Run modes

`direct` Skills can run from the Skill detail page. They must have a selected tenant model connection, pass readiness checks, and use the Skill's recommended Agent profile unless an explicitly compatible profile is supplied.

`agent-chat` Skills require capabilities that the direct form does not represent safely, such as uploaded files, bound business data, interactive approvals, or a longer operator workflow. Their detail page routes to Agent chat with the Skill and recommended profile preselected.

Both paths use the normal Agent runtime. Direct runs therefore share conversation persistence, tenant gateway resolution, tool grants, cancellation, execution limits, and runtime fencing with chat rather than maintaining a separate LLM client.

## Readiness

`AgentCapabilitiesService` is the single readiness evaluator used by the catalog, detail view, selector, and direct-run preflight.

| Status | Meaning | Execution |
| --- | --- | --- |
| `ready` | Hard dependencies are present and required model capabilities are verified where a probe exists. | Allowed |
| `attention` | Hard dependencies are present, but a capability is unknown/unverified or the Skill requires Agent chat. | Allowed in its declared run mode |
| `blocked` | A hard tool group, enabled model connection, connection health check, or explicit model capability is missing. | Disabled |

Readiness responses include structured blockers and warnings. A `setupPath` points to the relevant in-product configuration page. Reserved catalog slots always return an explicit `reserved` blocker.

Model capability rules are intentionally conservative:

- `false` means explicitly unsupported and blocks a Skill that requires that capability.
- `null` means unknown. It produces a warning but does not claim support or block a first run.
- `toolCallingVerified: true` is accepted only from the real two-request tool round-trip probe.
- A provider declaration of tool support without that probe remains `attention`.
- Failed model connections are excluded when evaluating whether another enabled connection can satisfy a Skill.

## Adding or changing a Skill

1. Use an Agent Skills-compatible lowercase slug. Legacy `skill_XX` keys are reserved stable links only.
2. Describe both what the Skill does and when it should be selected.
3. Define a closed input schema with clear field titles, descriptions, bounds, and defaults.
4. Grant only tools the instructions may use. Add `toolRequirements` only for tools without which the Skill cannot produce a valid result.
5. Choose `agent-chat` when the workflow needs files, bound data, or interactive approval.
6. Select a default Agent profile that contains every hard tool group.
7. State evidence rules, failure behavior, and the required deliverable in the instructions.
8. Add current HTTPS provenance/reference URLs, a semantic version, license, and compatibility note.
9. Run catalog validation, focused capability/Skill tests, and API/web type checks.

## References

- [Agent Skills specification](https://agentskills.io/specification)
- [Agent Skills creation best practices](https://agentskills.io/skill-creation/best-practices)
- [Adding Skills support to an agent](https://agentskills.io/client-implementation/adding-skills-support)
- [Using scripts in Skills](https://agentskills.io/skill-creation/using-scripts)
- [Anthropic Skills examples](https://github.com/anthropics/skills)
- [OpenAI plugins and data-analysis Skills](https://github.com/openai/plugins)
- [Model Context Protocol servers](https://github.com/modelcontextprotocol/servers)
