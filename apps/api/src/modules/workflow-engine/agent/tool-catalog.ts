import { ToolSpec } from './agent-types';

/**
 * 工具目录 —— 把"哪些工具能给 agent 用 + 怎么描述给 LLM"这件事独立出来。
 *
 * agent_loop 节点的 params.tools 是一个工具名白名单(WorkflowNodeType[]);
 * 我们从已注册 action 的 description + paramsSchema 投影出 ToolSpec,
 * 再格式化成 LLM prompt 里的工具清单。
 *
 * 为什么不直接把所有 action 都给 agent:
 *   - 安全:agent 只能碰白名单内的工具(避免它自己去发邮件/打外部 HTTP)
 *   - 聚焦:工具越少,LLM 选得越准(已知的 tool-overload 现象)
 *   - 可控成本:把 image_generate 这种贵工具排除在某些 agent 之外
 */

/** action 注册表的最小接口(便于测试时注入假对象) */
export interface ActionLike {
  type: string;
  description: string;
  paramsSchema: Record<string, { type?: string; required?: boolean; description?: string }>;
}

export interface CatalogSource {
  /** 返回某个 type 的 action(未注册返回 undefined) */
  get(type: string): ActionLike | undefined;
  /** 列出全部已注册 action */
  list(): ActionLike[];
}

/** 一律不暴露给 agent 的"危险/外部副作用"工具(除非显式开 allowDangerous) */
const DANGEROUS_TOOLS = new Set<string>([
  'email_send',
  'webhook_emit',
  'http_request',
  'memory_save',
  'amazon_sync_orders',
  'amazon_sync_inventory',
  'amazon_pull_report',
  'image_generate',
  'ppc_autopilot_tick',
]);

/** agent 自己不应该再递归调用的编排类节点(避免无限套娃 / 语义混乱) */
const NON_AGENT_TOOLS = new Set<string>([
  'agent_loop',
  'plan',
  'manual_input',
  'noop',
  'parallel_map',
  'loop_until',
  'branch',
  'switch',
  'call_workflow',
  'try_catch',
  'throw',
  'wait_event',
]);

// A newly registered action may mutate data, incur charges, or start a child run.
// The implicit catalog contains reviewed read and data-processing actions only.
const DEFAULT_TOOLS = [
  'knowledge_search', 'transform', 'filter', 'map_expr', 'aggregate', 'template',
  'llm_classify', 'llm_extract', 'llm_score', 'llm_generate', 'critic', 'summarize',
];

/**
 * 解析白名单 → ToolSpec[]。
 *   - 未配置时使用默认集；显式空列表表示禁止调用工具
 *   - 过滤掉未注册、危险(除非 allowDangerous)、不可 agent 化的工具
 */
export function buildCatalog(
  source: CatalogSource,
  allowed?: string[],
  opts: { allowDangerous?: boolean } = {},
): ToolSpec[] {
  const names = allowed ?? DEFAULT_TOOLS;

  const specs: ToolSpec[] = [];
  for (const name of new Set(names)) {
    if (NON_AGENT_TOOLS.has(name)) continue;
    if (!opts.allowDangerous && DANGEROUS_TOOLS.has(name)) continue;
    const action = source.get(name);
    if (!action) continue; // 未注册的跳过(validator 会另外报 unknown_type)
    specs.push({
      name: action.type,
      description: action.description ?? action.type,
      params: normalizeParams(action.paramsSchema),
    });
  }
  return specs;
}

function normalizeParams(
  schema: Record<string, { type?: string; required?: boolean; description?: string }>,
): ToolSpec['params'] {
  const out: ToolSpec['params'] = {};
  for (const [k, v] of Object.entries(schema ?? {})) {
    out[k] = {
      type: v?.type ?? 'string',
      required: Boolean(v?.required),
      description: v?.description,
    };
  }
  return out;
}

/** 把 ToolSpec[] 渲染成 LLM 看的工具清单文本 */
export function formatCatalog(specs: ToolSpec[]): string {
  if (specs.length === 0) return '(没有可用工具 —— 只能基于已知信息直接作答)';
  return specs
    .map((s) => {
      const params = Object.entries(s.params)
        .map(([name, p]) => {
          const req = p.required ? ', 必填' : '';
          const desc = p.description ? ` —— ${p.description}` : '';
          return `      • ${name} (${p.type}${req})${desc}`;
        })
        .join('\n');
      return `- ${s.name}: ${s.description}${params ? '\n' + params : ''}`;
    })
    .join('\n');
}

/** 工具名 → spec 的快查表 */
export function indexCatalog(specs: ToolSpec[]): Map<string, ToolSpec> {
  const m = new Map<string, ToolSpec>();
  for (const s of specs) m.set(s.name, s);
  return m;
}

/**
 * 轻量校验 agent 给出的工具输入是否满足必填字段。
 * 返回缺失字段列表(空 = 通过)。不做类型强校验(交给具体 action),只挡明显遗漏。
 */
export function missingRequiredParams(spec: ToolSpec | undefined, input: Record<string, any>): string[] {
  if (!spec) return [];
  const missing: string[] = [];
  for (const [name, p] of Object.entries(spec.params)) {
    if (p.required && (input == null || input[name] === undefined || input[name] === null || input[name] === '')) {
      missing.push(name);
    }
  }
  return missing;
}
