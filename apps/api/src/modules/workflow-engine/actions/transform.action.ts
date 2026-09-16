import { Injectable } from '@nestjs/common';
import { ActionContext, ActionResult, WorkflowAction } from '../types';

/**
 * transform action —— 纯函数式数据变换（无 IO）。
 * 不允许任意 JS（避免远程代码执行风险）；只允许声明式的"操作清单"。
 *
 * params:
 *   input: any (可含 templating)
 *   operations: Array<Op>  顺序执行
 *
 * 支持的 op:
 *   - { op: 'pick', keys: [...] }                  从 object 挑字段
 *   - { op: 'omit', keys: [...] }                  反向：删字段
 *   - { op: 'map', expr: 'item.x' }                array.map(item => item.x)；expr 是 path
 *   - { op: 'filter_eq', key, value }              array.filter(item[key] === value)
 *   - { op: 'sort_by', key, order }                array.sort by key
 *   - { op: 'take', n }                            前 n 个
 *   - { op: 'unique', key? }                       去重
 *   - { op: 'count' }                              array.length / Object.keys.length
 *   - { op: 'sum', key? }                          数值汇总
 *   - { op: 'join', sep }                          array.join
 *   - { op: 'lower' | 'upper' | 'trim' }           字符串变换
 *   - { op: 'json_parse' | 'json_stringify' }
 *   - { op: 'default', value }                     null/undefined 时给默认值
 */
@Injectable()
export class TransformAction implements WorkflowAction {
  type = 'transform' as const;
  description = '纯函数式数据变换（无 IO）：pick / map / filter / sort / sum 等';
  paramsSchema = {
    input: { type: 'any', required: true, description: '要变换的数据' },
    operations: { type: 'array', required: true, description: '操作清单，顺序执行' },
  };

  async execute(params: Record<string, any>, _ctx: ActionContext): Promise<ActionResult> {
    let cur: any = params.input;
    const ops: any[] = Array.isArray(params.operations) ? params.operations : [];
    for (const op of ops) {
      cur = applyOp(cur, op);
    }
    return { outputs: { result: cur }, summary: `transformed via ${ops.length} ops` };
  }
}

function applyOp(input: any, op: any): any {
  switch (op?.op) {
    case 'pick': {
      if (input == null || typeof input !== 'object') return input;
      const out: any = {};
      for (const k of op.keys ?? []) if (k in input) out[k] = input[k];
      return out;
    }
    case 'omit': {
      if (input == null || typeof input !== 'object') return input;
      const out = { ...input };
      for (const k of op.keys ?? []) delete out[k];
      return out;
    }
    case 'map': {
      if (!Array.isArray(input)) return input;
      const path: string[] = String(op.expr ?? '').split('.').filter(Boolean);
      return input.map((item) => path.reduce((acc, k) => (acc == null ? null : acc[k]), item));
    }
    case 'filter_eq': {
      if (!Array.isArray(input)) return input;
      return input.filter((item) => item != null && item[op.key] === op.value);
    }
    case 'filter_gt': {
      if (!Array.isArray(input)) return input;
      return input.filter((item) => item != null && Number(item[op.key]) > Number(op.value));
    }
    case 'filter_lt': {
      if (!Array.isArray(input)) return input;
      return input.filter((item) => item != null && Number(item[op.key]) < Number(op.value));
    }
    case 'sort_by': {
      if (!Array.isArray(input)) return input;
      const order = op.order === 'desc' ? -1 : 1;
      return [...input].sort((a, b) => {
        const av = a?.[op.key];
        const bv = b?.[op.key];
        if (av < bv) return -1 * order;
        if (av > bv) return 1 * order;
        return 0;
      });
    }
    case 'take':
      return Array.isArray(input) ? input.slice(0, Number(op.n) || 0) : input;
    case 'unique': {
      if (!Array.isArray(input)) return input;
      if (op.key) {
        const seen = new Set();
        return input.filter((item) => {
          const k = item?.[op.key];
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
      }
      return Array.from(new Set(input));
    }
    case 'count': {
      if (Array.isArray(input)) return input.length;
      if (input && typeof input === 'object') return Object.keys(input).length;
      if (typeof input === 'string') return input.length;
      return 0;
    }
    case 'sum': {
      if (!Array.isArray(input)) return 0;
      return input.reduce((s, item) => s + (Number(op.key ? item?.[op.key] : item) || 0), 0);
    }
    case 'join':
      return Array.isArray(input) ? input.join(String(op.sep ?? ',')) : input;
    case 'lower':
      return typeof input === 'string' ? input.toLowerCase() : input;
    case 'upper':
      return typeof input === 'string' ? input.toUpperCase() : input;
    case 'trim':
      return typeof input === 'string' ? input.trim() : input;
    case 'json_parse':
      try { return typeof input === 'string' ? JSON.parse(input) : input; } catch { return null; }
    case 'json_stringify':
      try { return JSON.stringify(input); } catch { return ''; }
    case 'default':
      return input == null || input === '' ? op.value : input;
    default:
      throw new Error(`unknown transform op: ${op?.op}`);
  }
}
