import { Injectable } from '@nestjs/common';
import { ActionContext, ActionResult, WorkflowAction } from '../types';
import { buildScope, evaluateExpression, interpolate, EvalScope } from '../expr';

/**
 * 表达式驱动的数据/控制节点 —— 全部纯函数、无 IO，复用安全表达式引擎。
 *
 * 这些节点让 DAG 具备真正的"逻辑编排"能力(分支/过滤/映射/聚合/断言),
 * 而不必为每个小逻辑写一个外部脚本。
 *
 * 表达式作用域: 上游节点(按 id) + inputs + $ 根；逐项类节点额外注入 `item` / `index`。
 */

function scopeOf(ctx: ActionContext, extra?: Record<string, any>): EvalScope {
  return buildScope({ upstream: ctx.upstream, runInputs: ctx.runInputs, extra });
}

function asArray(v: any): any[] {
  return Array.isArray(v) ? v : v == null ? [] : [v];
}

// ─── switch：多路分支 ───
@Injectable()
export class SwitchAction implements WorkflowAction {
  type = 'switch' as const;
  description = '多路分支：求值 expr,与 cases 的 key 匹配,输出 branch=匹配到的 key(否则 default)';
  paramsSchema = {
    expr: { type: 'string', required: true, description: '要匹配的表达式(返回值与 case key 比对)' },
    cases: { type: 'array', required: true, description: '可选 key 列表,例 ["high","low"]' },
    default: { type: 'string', required: false, description: '无匹配时的 branch,默认 "default"' },
  };

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const value = evaluateExpression(String(params.expr ?? ''), scopeOf(ctx));
    const cases: string[] = Array.isArray(params.cases) ? params.cases.map(String) : [];
    const key = String(value);
    const branch = cases.includes(key) ? key : String(params.default ?? 'default');
    return { outputs: { value, branch }, summary: `switch → ${branch}` };
  }
}

// ─── filter：按谓词过滤数组 ───
@Injectable()
export class FilterAction implements WorkflowAction {
  type = 'filter' as const;
  description = '按谓词表达式过滤数组;谓词里可用 item / index';
  paramsSchema = {
    input: { type: 'any', required: true, description: '要过滤的数组(可模板引用)' },
    predicate: { type: 'string', required: true, description: 'boolean 表达式,例 "item.score > 0.5"' },
  };

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const arr = asArray(params.input);
    const pred = String(params.predicate ?? 'true');
    const result = arr.filter((item, index) => {
      try { return Boolean(evaluateExpression(pred, scopeOf(ctx, { item, index }))); } catch { return false; }
    });
    return { outputs: { result, count: result.length, removed: arr.length - result.length }, summary: `filter ${arr.length} → ${result.length}` };
  }
}

// ─── map_expr：逐项映射 ───
@Injectable()
export class MapExprAction implements WorkflowAction {
  type = 'map_expr' as const;
  description = '用表达式对数组逐项映射;表达式里可用 item / index';
  paramsSchema = {
    input: { type: 'any', required: true, description: '要映射的数组' },
    expr: { type: 'string', required: true, description: '映射表达式,例 "{ name: item.title, n: index }"' },
  };

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const arr = asArray(params.input);
    const ex = String(params.expr ?? 'item');
    const result = arr.map((item, index) => {
      try { return evaluateExpression(ex, scopeOf(ctx, { item, index })); } catch { return null; }
    });
    return { outputs: { result, count: result.length }, summary: `mapped ${result.length} items` };
  }
}

// ─── aggregate：聚合 ───
@Injectable()
export class AggregateAction implements WorkflowAction {
  type = 'aggregate' as const;
  description = '聚合数组:count/sum/avg/min/max/group_by/stats';
  paramsSchema = {
    input: { type: 'any', required: true, description: '数组' },
    op: { type: 'string', required: true, description: 'count|sum|avg|min|max|group_by|stats' },
    key: { type: 'string', required: false, description: '取值字段(sum/avg/min/max/group_by 用),支持点路径' },
  };

  async execute(params: Record<string, any>, _ctx: ActionContext): Promise<ActionResult> {
    const arr = asArray(params.input);
    const op = String(params.op ?? 'count');
    const key: string | undefined = params.key ? String(params.key) : undefined;
    const valOf = (x: any) => (key ? getPath(x, key) : x);
    const nums = arr.map((x) => Number(valOf(x))).filter((n) => !Number.isNaN(n));

    let result: any;
    switch (op) {
      case 'count': result = arr.length; break;
      case 'sum': result = nums.reduce((s, n) => s + n, 0); break;
      case 'avg': result = nums.length ? nums.reduce((s, n) => s + n, 0) / nums.length : 0; break;
      case 'min': result = nums.length ? Math.min(...nums) : null; break;
      case 'max': result = nums.length ? Math.max(...nums) : null; break;
      case 'group_by': {
        const groups: Record<string, any[]> = {};
        for (const x of arr) { const g = String(valOf(x)); (groups[g] ??= []).push(x); }
        result = groups;
        break;
      }
      case 'stats': {
        const sum = nums.reduce((s, n) => s + n, 0);
        const avg = nums.length ? sum / nums.length : 0;
        result = { count: arr.length, sum, avg, min: nums.length ? Math.min(...nums) : null, max: nums.length ? Math.max(...nums) : null };
        break;
      }
      default: result = arr.length;
    }
    return { outputs: { result }, summary: `aggregate ${op} → ${typeof result === 'object' ? '…' : result}` };
  }
}

// ─── set_vars：计算命名变量 ───
@Injectable()
export class SetVarsAction implements WorkflowAction {
  type = 'set_vars' as const;
  description = '计算一组命名变量(表达式),输出为对象供下游引用';
  paramsSchema = {
    vars: { type: 'object', required: true, description: '{ name: "<expression>" } 映射' },
  };

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const vars = params.vars && typeof params.vars === 'object' ? params.vars : {};
    const scope = scopeOf(ctx);
    const out: Record<string, any> = {};
    for (const [name, ex] of Object.entries(vars)) {
      try { out[name] = evaluateExpression(String(ex), scope); } catch { out[name] = null; }
    }
    return { outputs: out, summary: `set ${Object.keys(out).length} vars` };
  }
}

// ─── template：渲染文本模板 ───
@Injectable()
export class TemplateAction implements WorkflowAction {
  type = 'template' as const;
  description = '渲染字符串模板(含 {{ 表达式 }})—— 用于拼 prompt / 消息 / 报告';
  paramsSchema = {
    template: { type: 'string', required: true, description: '含 {{ ... }} 的模板' },
  };

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const text = interpolate(String(params.template ?? ''), scopeOf(ctx));
    return { outputs: { text: String(text) }, summary: `rendered ${String(text).length} chars` };
  }
}

// ─── assert：工作流内护栏 ───
@Injectable()
export class AssertAction implements WorkflowAction {
  type = 'assert' as const;
  description = '断言:条件为假则该节点失败(配合 continueOnError=false 可中断 run)';
  paramsSchema = {
    condition: { type: 'string', required: true, description: 'boolean 表达式' },
    message: { type: 'string', required: false, description: '失败时的错误信息' },
  };

  async execute(params: Record<string, any>, ctx: ActionContext): Promise<ActionResult> {
    const ok = Boolean(evaluateExpression(String(params.condition ?? 'true'), scopeOf(ctx)));
    if (!ok) throw new Error(String(params.message ?? `assertion failed: ${params.condition}`));
    return { outputs: { ok: true }, summary: 'assertion passed' };
  }
}

function getPath(obj: any, path: string): any {
  let cur = obj;
  for (const seg of path.split('.')) { if (cur == null) return undefined; cur = cur[seg]; }
  return cur;
}
