import { Expr } from './ast';
import { parse } from './parser';
import { hasFunction } from './functions';

/**
 * 静态分析表达式 —— 不求值,只看它"引用了什么"。
 * 用于工作流校验:检测引用了不存在的上游节点 / 未知函数。
 *
 * refs:  作为数据根引用的标识符(成员链最左侧的 ident,以及裸 ident)。
 *        例 "step1.outputs.n + inputs.x" → refs = ["step1", "inputs"]
 * calls: 调用的函数名。例 "round(avg(xs), 2)" → calls = ["round","avg"]
 * unknownFns: calls 中不在白名单里的(可疑拼写)。
 */
export interface ExprAnalysis {
  refs: string[];
  calls: string[];
  unknownFns: string[];
}

const KEYWORDS = new Set(['true', 'false', 'null', 'in']);

export function analyzeExpression(src: string): ExprAnalysis {
  const refs = new Set<string>();
  const calls = new Set<string>();
  let ast: Expr;
  try {
    ast = parse(src);
  } catch {
    return { refs: [], calls: [], unknownFns: [] };
  }

  const walk = (node: Expr, isCalleePos = false) => {
    switch (node.kind) {
      case 'ident':
        if (!KEYWORDS.has(node.name)) {
          if (isCalleePos) calls.add(node.name);
          else refs.add(node.name);
        }
        break;
      case 'member':
        walk(node.object); // 只看最左根
        break;
      case 'index':
        walk(node.object);
        walk(node.index);
        break;
      case 'call':
        walk(node.callee, true);
        node.args.forEach((a) => walk(a));
        break;
      case 'unary':
        walk(node.operand);
        break;
      case 'binary':
      case 'logical':
        walk(node.left);
        walk(node.right);
        break;
      case 'conditional':
        walk(node.test);
        walk(node.consequent);
        walk(node.alternate);
        break;
      case 'array':
        node.items.forEach((i) => walk(i));
        break;
      case 'object':
        node.props.forEach((p) => walk(p.value));
        break;
    }
  };
  walk(ast);

  const callList = [...calls];
  return {
    refs: [...refs],
    calls: callList,
    unknownFns: callList.filter((c) => !hasFunction(c)),
  };
}

/** 提取一个含 {{ }} 的字符串里的所有内嵌表达式 */
export function extractTemplateExprs(s: string): string[] {
  const out: string[] = [];
  const re = /\{\{([^}]+)\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) out.push(m[1].trim());
  return out;
}
