# 工作台 Agent Harness

同一个跨境业务任务可以选用不同模型。工作台把「下一步问模型、执行授权工具、读取结果、继续还是结束」放入统一循环，把消息编码、推理签名和流式结果的解析留给对应协议的适配器。这样可以对同一个工具做一次授权，也可以用相同事件追踪不同模型的一次运行。

## 代码入口

| 使用场景 | 入口 | 回合由谁控制 |
| --- | --- | --- |
| 聊天与网关子 Agent | `GatewayAgentRuntime` | Harness 控制模型步数和工具批次。父任务、子任务与收尾共用模型调用与委派额度 |
| 原生 Anthropic 聊天 | `AnthropicAgentRuntime` | 同一循环处理工具轮、修订与终止，沿用已有审批、计费和上下文投影 |
| 工作流 Agent 节点 | `AgentLoopAction` | 节点或工作流选择连接与模型。工具来自该节点的授权清单，显式空清单只允许回答 |
| 模型连接验收 | `ModelGatewayService.test` | 用一次或两次模型决策检查指定连接。开启工具验收时，第二次响应必须准确读回本地工具产生的随机值 |
| 另一个 Node.js 项目 | `@neptune-ai/agent-harness` | 安装独立包，提供模型和业务工具。可从共享包订阅事件、传入取消信号和共享预算 |

工作台采用 Chat Completions、Responses、Anthropic Messages 三种协议。带思考的模型需要在同一回合按协议原样回送 reasoning、签名或响应项。协议适配器保留这些内容，生命周期事件只包含步号、阶段、预算与结束原因。

## 一次执行如何受控

1. 宿主确认当前账户、模型连接、工具授权和运行身份。网关按所选模型的能力准备上下文，并根据预算裁剪历史和工具结果。完整对话历史由业务存储保管。
2. Harness 在每次模型决策和工具执行的边界检查取消信号。并发委派先同步预留预算。已派发的外部操作仍由提供方决定是否支持撤销。
3. 适配器验证工具请求并交给已授权的业务执行器。工作台聊天执行工具前复查运行租约。工作流的模型输出不能替换真实的租户、用户或连接。
4. 聊天的 OpenTelemetry span 记录 `agent.harness.run_started`、`step_started`、`step_finished`、`tools_started`、`tools_finished`、`run_finished`。监控写入出错不会触发工具重试。上层仍负责将任务结果写入数据库后再通知客户端完成。

核心每次循环最多 24 步，每批工具最多 16 个。具体入口还会施加自己的限制。网关父子任务共用 32 次模型调用和 8 次委派。工作流的 `maxSteps` 统计业务决策步，结构化输出的纠错调用和一次收尾总结分别受各自的调用上限约束。

## 四个设计参考

| 公开实现 | 采用的特性 | 在工作台的落点 |
| --- | --- | --- |
| OpenAI Codex | 将 thread、turn、流式事件及审批分开 | 复用已有会话和租约，为每次模型决策提供统一生命周期。 [OpenAI Docs · App Server](https://developers.openai.com/codex/app-server/) |
| DeepSeek Harness | 通过具名事件和显式 capability 连接宿主，审批交回有权限的宿主处理 | 观察扩展使用类型化事件。工具权限和执行身份由宿主提供。 [SDK 协议固定快照](https://github.com/deepseek-ai/deepseek-harness/blob/8bd073392eef6f54e921a093b95076248eb08cbb/packages/sdk/protocol/README.md) |
| Claude Code | 在获取上下文、使用工具、验证结果之间循环，接受中断 | 工具结果进入下一轮模型决策。模型连接测试会核对模型是否真正用到了工具返回值。 [Claude Code 的运行方式](https://code.claude.com/docs/en/how-claude-code-works) |
| Pi | 将运行循环、上下文变换、模型消息转换分开 | 原始记录与模型当轮看到的投影分开，协议适配器管理模型私有状态。 [Pi agent-core 固定快照](https://github.com/badlogic/pi-mono/blob/858357fe555e90cee09057cf843e001f63fbe56d/packages/agent/README.md) |

## 使用与验收

在工作台的「模型连接」选择连接和具体模型，运行工具能力测试。成功后，在聊天或工作流里选择同一连接和型号。套餐权限、访问区域和模型额度由服务商确定，换型号后应单独验证工具能力。

从仓库根目录可以重复执行以下检查。

```sh
pnpm --filter @neptune-ai/agent-harness test
pnpm --filter @linkfox/api exec vitest run src/modules/agent src/modules/model-gateway src/modules/workflow-engine src/modules/structured
pnpm --filter @linkfox/api exec tsc --noEmit
```

独立安装、模型接线和代码示例见 [npm 包说明](../../packages/agent-harness/README.md)。已有聊天与工作流仍通过工作台的 API 执行，项目权限与运行记录保存在宿主应用。

要覆盖可选的 Pi SDK 集成测试，在测试环境安装 `@earendil-works/pi-ai@1.5.2`，将 `PI_TEST_SDK_URL` 设为该环境中 `import.meta.resolve('@earendil-works/pi-ai/compat')` 的结果。测试在本机 HTTP 服务上运行，无需模型密钥。运行 PostgreSQL 并发测试时，使用专用测试数据库设置 `DATABASE_URL`，开启 `AGENT_RUN_DATABASE_TESTS=true` 再运行 `agent-run-lease.service.spec.ts`。

2026-11-19 的 0.1.1 回归中，百炼的 `qwen3.8-flash` 与 `deepseek-v4.1-flash` 各完成两次模型请求，准确读回一次本地只读工具生成的随机值，并分别记录 8 个生命周期事件。单次端到端耗时分别为 3.25 秒和 1.49 秒。此前 `qwen-max` 在百炼 Anthropic Messages 通道的首次严格结果比对失败，复测成功。`kimi-k2.5` 返回账户免费额度策略错误 HTTP 403。OpenAI 与 Anthropic 原厂协议路径使用本地 HTTP 回归验收。

0.1.1 在模型响应中断时丢弃未完成的工具调用。工作流遇到 HTTP 401、403 或 404 会结束当前结构化请求，保留准确的尝试次数。长对话裁剪优先保留最近用户指令的首尾，历史附件优先保留最近引用的 12 个不同素材。独立包支持在等待模型、工具、上下文或审批时立即取消，恢复历史后也会检查已经使用过的工具调用 ID。

0.1.2 将工具去重的范围扩大到整次聊天运行。某批请求含有本次对话已用的调用 ID 时，整批会在执行前被拒绝。父任务与专家各自维护模型调用 ID，面向界面和审批的工具事件 ID 在同一运行内保持唯一。跨进程重试或使用新 ID 再次提交同一订单时，业务工具仍须按订单号等业务键保证幂等。

当独立会话的宿主在 Pi 或工作台网关适配器之间切换时，新实例只读取公开的工具往来。仅原适配器实例可以取回自己的签名和私有推理。模型调用额度在上下文准备成功后扣减，独立会话的结束事件区分正常完成、取消和预算耗尽。
