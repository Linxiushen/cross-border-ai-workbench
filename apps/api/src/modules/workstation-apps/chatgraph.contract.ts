import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const source = z.object({ platform: z.string().max(100), url: z.string().max(4096), complete: z.enum(['unknown', 'provided', 'partial']) });
export const chatGraphSchema = z.object({
  schemaVersion: z.literal(2), revision: z.number().int().nonnegative(), id,
  title: z.string().min(1).max(240), description: z.string().max(5000),
  createdAt: z.string().max(64), updatedAt: z.string().max(64), mode: z.enum(['outline', 'ai']), source,
  messages: z.array(z.object({ id, role: z.enum(['user', 'assistant', 'unknown']), content: z.string().max(100_000) })).min(1).max(500),
  nodes: z.array(z.object({
    id, label: z.string().max(500), summary: z.string().max(10_000),
    type: z.enum(['topic', 'claim', 'evidence', 'question', 'action']),
    stance: z.enum(['user', 'ai', 'shared', 'unknown']),
    status: z.enum(['confirmed', 'proposed', 'rejected', 'revised', 'open']),
    sourceIds: z.array(id).max(500), parentId: id.nullable(), note: z.string().max(10_000),
    importance: z.number().int().min(1).max(5), x: z.number().finite().optional(), y: z.number().finite().optional(),
  })).min(1).max(200),
  edges: z.array(z.object({ id, source: id, target: id, type: z.enum(['contains', 'supports', 'challenges', 'revises', 'depends']), label: z.string().max(500) })).max(3000),
  sessions: z.array(z.object({ id, title: z.string().max(240), createdAt: z.string().max(64), mode: z.enum(['outline', 'ai']), source, messageIds: z.array(id).max(500), nodeIds: z.array(id).max(200) })).max(500).optional(),
  analysis: z.object({ model: z.string().max(200), generatedAt: z.string().max(64), durationMs: z.number(), inputTokens: z.number(), outputTokens: z.number(), calls: z.number(), chunkCount: z.number(), warnings: z.array(z.string().max(1000)).max(100) }).optional(),
});
export type ChatGraph = z.infer<typeof chatGraphSchema>;
export type SourceMessage = { id: string; role: 'user' | 'assistant'; content: string };

/** Export only visible text; tool payloads, attachments and hidden reasoning stay out. */
export function visibleText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => {
    if (typeof part === 'string') return part;
    return part && typeof part === 'object' && ['text', 'input_text', 'output_text'].includes(part.type) && typeof part.text === 'string' ? part.text : '';
  }).filter(Boolean).join('\n');
  if (content && typeof content === 'object' && 'text' in content && typeof content.text === 'string') return content.text;
  return '';
}

export function exportConversation(title: string | null, rows: Array<{ id: string; role: string; content: unknown }>) {
  const messages: SourceMessage[] = [];
  for (const row of rows) {
    if (row.role !== 'user' && row.role !== 'assistant') continue;
    const content = visibleText(row.content);
    if (!content.trim()) continue;
    if (content.length > 100_000) throw new BadRequestException('会话中有超过 100,000 字符的消息，请先拆分会话。');
    messages.push({ id: row.id, role: row.role, content });
  }
  if (!messages.length) throw new BadRequestException('该会话暂无可整理的文字消息。');
  if (messages.length > 500) throw new BadRequestException('一次最多整理 500 条文字消息，请先拆分会话。');
  const input = { title: title?.trim().slice(0, 240) || 'Agent 会话', source: { platform: 'Neptune Agent', url: '', complete: 'provided' as const }, messages };
  if (JSON.stringify(input).length > 2_000_000) throw new BadRequestException('会话内容超过知识服务的 2,000,000 字符限制，请先拆分会话。');
  return input;
}

/** A successful HTTP status is insufficient: reject invented, missing or foreign sources. */
export function validateImportedGraph(value: unknown, expected: SourceMessage[], mode: 'outline' | 'ai'): ChatGraph {
  const parsed = chatGraphSchema.safeParse(value);
  if (!parsed.success) throw new BadGatewayException('知识服务返回了不兼容的图谱，请检查 ChatGraph 版本。');
  const graph = parsed.data;
  const original = new Map(expected.map((message) => [message.id, message]));
  if (graph.mode !== mode || graph.messages.length !== expected.length || new Set(graph.messages.map((m) => m.id)).size !== expected.length || graph.messages.some((m) => original.get(m.id)?.content !== m.content || original.get(m.id)?.role !== m.role)) {
    throw new BadGatewayException('知识服务返回的来源与当前会话不一致，结果未采用。');
  }
  const nodes = new Set(graph.nodes.map((node) => node.id));
  if (nodes.size !== graph.nodes.length || new Set(graph.edges.map((edge) => edge.id)).size !== graph.edges.length || graph.nodes.some((node) => node.sourceIds.some((ref) => !original.has(ref)) || (node.parentId !== null && !nodes.has(node.parentId))) || graph.edges.some((edge) => !nodes.has(edge.source) || !nodes.has(edge.target))) {
    throw new BadGatewayException('知识服务返回了无法追溯的节点关系，结果未采用。');
  }
  return graph;
}

/** An original deterministic project exporter implementing the published schema, without upstream code or a model. */
export function createOutlineProject(input: ReturnType<typeof exportConversation>): ChatGraph {
  if (input.messages.length > 199) throw new BadRequestException('图谱项目一次最多支持 199 条文字消息，请先拆分会话。');
  const now = new Date().toISOString();
  const nodes: ChatGraph['nodes'] = [{ id: 'conversation', label: input.title, summary: '会话中提供的文字，按顺序保留并关联来源。', type: 'topic', stance: 'unknown', status: 'open', sourceIds: [], parentId: null, note: '此项目由工作台按公开数据契约导出，未执行语义分析或调用模型。', importance: 5 }];
  const edges: ChatGraph['edges'] = [];
  input.messages.forEach((message, index) => {
    const nodeId = `message-${index + 1}`;
    nodes.push({ id: nodeId, label: Array.from(message.content.split('\n').find((line) => line.trim()) || message.content).slice(0, 64).join(''), summary: Array.from(message.content).slice(0, 800).join(''), type: 'claim', stance: message.role === 'user' ? 'user' : 'ai', status: 'open', sourceIds: [message.id], parentId: 'conversation', note: '原文片段；完整正文见关联消息。发言角色不代表观点已被采纳。', importance: 3 });
    edges.push({ id: `relation-${index + 1}`, source: 'conversation', target: nodeId, type: 'contains', label: '来自会话' });
  });
  return validateImportedGraph({ schemaVersion: 2, revision: 0, id: `graph-${randomUUID()}`, title: input.title, description: '原文图谱项目，由真实会话构建；未进行 AI 语义分析。', createdAt: now, updatedAt: now, mode: 'outline', source: input.source, messages: input.messages, nodes, edges }, input.messages, 'outline');
}
