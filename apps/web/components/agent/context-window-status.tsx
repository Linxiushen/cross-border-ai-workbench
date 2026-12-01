import { hasContextReduction, type ContextWindowStatus } from '@/lib/agent-context-status';

/** Run-local status beside the composer; never part of the saved conversation. */
export function ContextWindowNotice({ status }: { status: ContextWindowStatus | null }) {
  if (!hasContextReduction(status)) return null;
  const changes = [
    status.historyTruncated ? '较早的历史仅按需引用摘录' : '',
    status.omittedTurns > 0 ? `${status.omittedTurns} 轮较早对话未加入本轮请求` : '',
    status.compactedToolResults > 0 ? `${status.compactedToolResults} 项工具结果已精简` : '',
    status.omittedEvidence > 0 ? `${status.omittedEvidence} 项参考资料仅保留摘录或未加入本轮请求` : '',
  ].filter(Boolean);

  return (
    <details className="mt-2 px-2 text-[11px] leading-5 text-ink-500">
      <summary className="w-fit cursor-pointer rounded-md focus-visible:outline-none focus-visible:shadow-ringClaude">
        本轮上下文已精简
      </summary>
      <p className="mt-1">{changes.join('；')}。聊天记录仍然保留。</p>
      {(status.historyTruncated || status.omittedTurns > 0) && <p>如需引用较早的关键事实，请在下一条消息中补充。</p>}
      <p className="mt-1 text-ink-400">预计输入 {status.estimatedInputTokens.toLocaleString('zh-CN')} / {status.inputLimitTokens.toLocaleString('zh-CN')} tokens</p>
    </details>
  );
}
