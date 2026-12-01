# @neptune-ai/agent-harness

Neptune 工作台的 Agent 执行内核，适合需要在 Node.js 服务中调用模型、执行工具、控制调用预算和接收运行事件的团队。要求 Node.js 22.12 或更高版本。核心包的运行时依赖数为零。

## 安装

下载交付的安装包，在目标项目中运行。

```sh
npm install ./neptune-ai-agent-harness-0.1.2.tgz
```

包支持 CommonJS、ES module 导入和 TypeScript 类型声明。在源码目录 `packages/agent-harness` 执行 `npm pack` 可以重新生成安装包。打包时直接编译工作台使用的同一份 TypeScript。

## 挂一个库存工具

下面的例子可以保存为 `inventory.mjs`，执行 `node inventory.mjs`。离线示例让模型回调先请求查库存，再使用工具结果回答。接入自己的模型时替换 `model` 回调，商品查询、授权、预算、取消和事件订阅可继续使用。

```js
import { defineHarnessTool, HarnessBudget, runToolSession } from '@neptune-ai/agent-harness';

const lookupStock = defineHarnessTool({
  name: 'lookup_stock',
  description: '读取指定 SKU 的可售库存',
  inputSchema: {
    type: 'object', properties: { sku: { type: 'string' } },
    required: ['sku'], additionalProperties: false,
  },
  effect: 'read',
  parseArgs(input) {
    if (typeof input?.sku !== 'string') throw new TypeError('sku required');
    return { sku: input.sku };
  },
  async execute({ sku }) {
    return { sku, available: 37 };
  },
});

const result = await runToolSession({
  messages: [{ role: 'user', content: 'SKU DEMO-1 还有多少件？' }],
  tools: [lookupStock],
  budget: new HarnessBudget({ modelCalls: 2, delegations: 0 }),
  signal: AbortSignal.timeout(15_000),
  model: async ({ messages }) => {
    const observation = messages.findLast((message) => message.role === 'tool');
    if (!observation) return { text: '', toolCalls: [
      { id: 'stock-1', name: 'lookup_stock', arguments: '{"sku":"DEMO-1"}' },
    ] };
    return { text: `当前可售库存为 ${JSON.parse(observation.content).value.available} 件。` };
  },
});
console.log(result.text);
```

工具的 `inputSchema` 告诉模型怎样组织参数，`parseArgs` 在宿主中校验实际收到的值。写操作使用 `effect: 'write'` 并由宿主在 `authorizeWrite` 中明确授权。给同一业务任务的多个会话传入同一个 `HarnessBudget`，各会话就会共用剩余额度。

从 0.1.1 起，取消会结束正在等待上下文、模型、审批或工具的会话。外部工具收到的 `signal` 可传给 `fetch` 等支持中止的接口。已提交的订单等外部写入需要由业务系统自行处理撤销。恢复会话时，运行器也会检查传给模型的历史工具调用 ID，防止同一调用重复执行。

0.1.2 会在上下文准备成功后才扣减模型调用额度。多个会话争用最后一次调用时，只有获得额度的会话会发出模型请求，其余会话的结束事件记录为 `budget_exhausted`。通过 `reserveToolCallBatch(calls, seen)` 可在执行前一次校验并预留整批调用 ID，每个独立的模型对话使用自己的 `Set`。

## 通过 Pi 接入模型

在 Node.js 22.19 或更高版本运行 `npm install @earendil-works/pi-ai@1.5.2`，然后将下面的 `model` 传给上例的 `runToolSession`。模型 ID 和密钥使用该供应商账户实际可用的配置。

```js
import { completeSimple, getModel } from '@earendil-works/pi-ai/compat';
import { createPiModel } from '@neptune-ai/agent-harness';

const model = createPiModel({
  model: getModel('anthropic', 'claude-sonnet-4-5'),
  completeSimple,
  options: { apiKey: process.env.ANTHROPIC_API_KEY },
  systemPrompt: '使用提供的库存工具回答商品库存问题。',
});
```

此工厂与 Pi 1.5.2 的 OpenAI Chat Completions 和 Anthropic Messages 适配器通过了本地 HTTP 两轮工具回归。工作台服务端还可通过 `createGatewayHarnessModel` 使用现有租户网关的 Chat Completions、Responses 和 Messages 协议。

同一连接和模型请复用同一个适配器实例，以便回传供应商签名。改变模型或连接时请新建实例。新实例从公开的助手文本、工具请求及执行结果继续任务，原连接的私有推理数据仅可由原实例读取。

## 核心接口

| 接口 | 用途 |
| --- | --- |
| `runToolSession` / `defineHarnessTool` | 向业务 Agent 提供模型、工具、上下文投影和授权规则，返回最终文本和会话记录 |
| `runAgentLoop` | 接入已有运行时。每轮返回 `finish`、`tools` 或 `continue`，调用者保留自己的流式协议和持久化方案 |
| `runToolBatch` / `validateToolBatch` | 校验工具批量请求与调用 ID，按顺序执行，或并发执行并收集各项结果 |
| `HarnessBudget` | 为同一任务及其子任务同步预留模型调用和委派额度 |
| `observeHarness` | 按顺序分发运行、决策和工具阶段的事件。监控系统异常由观察层隔离 |

工作台内置网关负责三种模型协议、凭据管理、服务端身份、MCP 工具授权和数据库租约。独立嵌入时由调用端提供模型身份、工具实现及业务存储。工具已向外部系统成功提交写入后，中断会停止后续步骤。外部写入的幂等键由业务系统管理。
