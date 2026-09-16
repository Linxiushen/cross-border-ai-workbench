import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service';
import { MCPRegistry } from '../../mcp/mcp.registry';

export interface WorkflowNode {
  id: string;
  tool: string;
  /** 节点的 input。可以引用上游 node：`{{ $.s1.output.keyword }}` */
  input: Record<string, any>;
  position?: { x: number; y: number };
}

export interface WorkflowEdge {
  source: string;
  target: string;
}

export interface WorkflowGraph {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export interface WorkflowRun {
  status: 'running' | 'done' | 'failed';
  steps: Array<{
    nodeId: string;
    tool: string;
    status: 'pending' | 'running' | 'done' | 'failed';
    output?: any;
    artifacts?: any[];
    durationMs?: number;
    error?: string;
  }>;
  totalDurationMs: number;
}

@Injectable()
export class WorkflowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: MCPRegistry,
  ) {}

  async create(opts: { tenantId: string; userId: string; name: string; description?: string; graph: WorkflowGraph }) {
    this.validateGraph(opts.graph);
    return this.prisma.workflowTemplate.create({
      data: {
        tenantId: opts.tenantId,
        userId: opts.userId,
        name: opts.name,
        description: opts.description,
        graph: opts.graph as any,
      },
    });
  }

  async update(tenantId: string, id: string, patch: Partial<{ name: string; description: string; graph: WorkflowGraph }>) {
    const existing = await this.prisma.workflowTemplate.findUnique({ where: { id } });
    if (!existing || existing.tenantId !== tenantId) throw new NotFoundException();
    if (patch.graph) this.validateGraph(patch.graph);
    return this.prisma.workflowTemplate.update({
      where: { id },
      data: {
        ...(patch.name && { name: patch.name }),
        ...(patch.description !== undefined && { description: patch.description }),
        ...(patch.graph && { graph: patch.graph as any }),
      },
    });
  }

  list(tenantId: string) {
    return this.prisma.workflowTemplate.findMany({
      where: { tenantId },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async get(tenantId: string, id: string) {
    const wf = await this.prisma.workflowTemplate.findUnique({ where: { id } });
    if (!wf || wf.tenantId !== tenantId) throw new NotFoundException();
    return wf;
  }

  async remove(tenantId: string, id: string) {
    await this.prisma.workflowTemplate.deleteMany({ where: { id, tenantId } });
    return { deleted: true };
  }

  /**
   * 执行 workflow。拓扑排序后按层并行运行。
   * 节点之间通过 `{{ $.<sourceNodeId>.output.<path> }}` 引用上游结果。
   */
  async execute(tenantId: string, userId: string, id: string): Promise<WorkflowRun> {
    const wf = await this.get(tenantId, id);
    const graph = wf.graph as unknown as WorkflowGraph;

    const dependents: Record<string, string[]> = {};
    const inDegree: Record<string, number> = {};
    for (const n of graph.nodes) {
      dependents[n.id] = [];
      inDegree[n.id] = 0;
    }
    for (const e of graph.edges) {
      dependents[e.source].push(e.target);
      inDegree[e.target] = (inDegree[e.target] ?? 0) + 1;
    }

    const run: WorkflowRun = {
      status: 'running',
      steps: graph.nodes.map((n) => ({ nodeId: n.id, tool: n.tool, status: 'pending' })),
      totalDurationMs: 0,
    };
    const outputs: Record<string, any> = {};
    const t0 = Date.now();

    let ready = graph.nodes.filter((n) => inDegree[n.id] === 0).map((n) => n.id);
    while (ready.length > 0) {
      const layer = ready;
      ready = [];

      await Promise.all(
        layer.map(async (nodeId) => {
          const node = graph.nodes.find((n) => n.id === nodeId)!;
          const step = run.steps.find((s) => s.nodeId === nodeId)!;
          step.status = 'running';
          const t0n = Date.now();
          try {
            const resolvedInput = this.resolveTemplate(node.input, outputs);
            const result = await this.registry.get(node.tool).execute(resolvedInput, {
              tenantId,
              userId,
            });
            outputs[nodeId] = result.output;
            step.status = 'done';
            step.output = result.output;
            step.artifacts = result.artifacts;
            step.durationMs = Date.now() - t0n;
          } catch (e: any) {
            step.status = 'failed';
            step.error = e.message;
            step.durationMs = Date.now() - t0n;
            run.status = 'failed';
          }
        }),
      );

      if (run.status === 'failed') break;

      for (const id of layer) {
        for (const next of dependents[id]) {
          inDegree[next]--;
          if (inDegree[next] === 0) ready.push(next);
        }
      }
    }

    if (run.status === 'running') run.status = 'done';
    run.totalDurationMs = Date.now() - t0;
    return run;
  }

  /** 递归把 `{{ $.<nodeId>.output.<jsonpath> }}` 替换为实际值 */
  private resolveTemplate(input: any, outputs: Record<string, any>): any {
    if (typeof input === 'string') {
      const m = input.match(/^\{\{\s*\$\.(\w+)\.output(?:\.([\w.]+))?\s*\}\}$/);
      if (m) {
        const [, nodeId, path] = m;
        const o = outputs[nodeId];
        if (!o) return undefined;
        if (!path) return o;
        return path.split('.').reduce((acc: any, k) => (acc == null ? undefined : acc[k]), o);
      }
      return input;
    }
    if (Array.isArray(input)) return input.map((v) => this.resolveTemplate(v, outputs));
    if (input && typeof input === 'object') {
      const out: any = {};
      for (const k of Object.keys(input)) out[k] = this.resolveTemplate(input[k], outputs);
      return out;
    }
    return input;
  }

  private validateGraph(graph: WorkflowGraph) {
    if (!graph.nodes || graph.nodes.length === 0) throw new BadRequestException('empty workflow');
    const ids = new Set(graph.nodes.map((n) => n.id));
    for (const n of graph.nodes) {
      if (!this.registry.has(n.tool)) throw new BadRequestException(`unknown tool: ${n.tool}`);
    }
    for (const e of graph.edges) {
      if (!ids.has(e.source) || !ids.has(e.target)) {
        throw new BadRequestException(`edge references unknown node: ${e.source} → ${e.target}`);
      }
    }
    // 简单环检测
    const visited = new Set<string>();
    const onStack = new Set<string>();
    const adj: Record<string, string[]> = {};
    for (const n of graph.nodes) adj[n.id] = [];
    for (const e of graph.edges) adj[e.source].push(e.target);

    const dfs = (nodeId: string): boolean => {
      if (onStack.has(nodeId)) return true;
      if (visited.has(nodeId)) return false;
      visited.add(nodeId);
      onStack.add(nodeId);
      for (const nx of adj[nodeId]) if (dfs(nx)) return true;
      onStack.delete(nodeId);
      return false;
    };
    for (const n of graph.nodes) {
      if (dfs(n.id)) throw new BadRequestException('workflow has a cycle');
    }
  }
}
