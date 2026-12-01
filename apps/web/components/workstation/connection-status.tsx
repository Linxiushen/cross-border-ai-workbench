import { Chip } from '@/components/ui/primitives';
import type { GatewayConnection, GatewayProtocol } from '@/lib/workstation-api';

export function ConnectionStatus({ connection }: { connection: GatewayConnection }) {
  if (!connection.enabled) return <Chip>已停用</Chip>;
  if (connection.health === 'ok') return <Chip tone="success"><span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />已验证</Chip>;
  if (connection.health === 'error') return <Chip tone="danger">连接异常</Chip>;
  return <Chip>待验证</Chip>;
}

export function protocolLabel(protocol: GatewayProtocol) {
  return protocol === 'openai_responses' ? 'OpenAI Responses' : protocol === 'anthropic_messages' ? 'Anthropic Messages' : 'OpenAI Chat Completions';
}

export function formatTime(value: string | null) {
  if (!value) return '尚未验证';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '时间未知';
  return date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
