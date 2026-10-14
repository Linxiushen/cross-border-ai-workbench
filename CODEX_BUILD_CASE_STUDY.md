# Cross-border AI Workbench: a project developed with Codex

I developed this commerce workbench with Codex as a coding assistant. The project combines a web workspace, a NestJS API, an agent runtime, tool dispatch, product research, listing tools, image jobs, and workflows in a pnpm monorepo. Its UI currently uses the name Neptune.AI.

## A focused demonstration

Use a product-research request to explain the application boundary: the web client sends a request to the API, the configured agent runtime plans and dispatches available tools, and the workspace displays the results. The runtime contains planning, context management, approvals, tool selection, recovery, and budget controls.

Useful starting points are:

- `apps/api/src/modules/agent/runtime/anthropic-agent.runtime.ts`: the agent execution loop and its collaborating services.
- `apps/api/src/mcp/dispatcher/mcp-tool-dispatcher.service.ts`: tool dispatch.
- `apps/api/src/modules/workflow-engine/`: persisted workflow execution.

These are implemented source areas for an engineering walkthrough. They do not imply that every integration is live or that every historical change has an accompanying Codex session record.

## Reproduce the project

Follow [README.md](README.md). The default setup uses local dependencies and mock AI/search providers. Live model output, market data, publishing, and payment integrations need the operator's provider accounts, permissions, and configuration. Mock results must remain labeled as demonstrations.

Codex was used during development; the application itself currently provides a mock agent runtime or an Anthropic-compatible runtime. No official Codex runtime integration is claimed. It is not necessary to replace those runtime adapters to explain how the project was developed with Codex.

## Release scope

The MIT source release includes the API, web application, shared types, SDK/CLI source, and optional clients. It excludes production credentials, account exports, operational databases, and the original deployment environment. The default reproducible walkthrough should use the API and web app; mobile, desktop, and browser-extension clients are optional.

The reviewed source baseline is commit `cfe0100ce80991760b7fd600546f16f9cc485909`. Its [application CI run](https://github.com/Linxiushen/cross-border-ai-workbench/actions/runs/35117697008) passed the unit-tests, typecheck, and end-to-end jobs, including API/Web builds and Playwright. This verifies that baseline, rather than every live external provider integration.

During preparation on 2026-10-14, Codex reviewed its documentation, runtime structure, and source-release boundaries. That review did not invoke production services or paid providers.

## 中文简介

Neptune.AI 是我使用 Codex 辅助开发的跨境电商 AI 工作台，主要用于展示完整 Agent 执行、工具分发和工作流的工程结构。申请演示应围绕一个清楚的使用路径，区分默认 mock 模式与真实供应商调用，并附可复现的安装步骤。Codex 的开发辅助作用与应用运行时所使用的模型是独立概念。
