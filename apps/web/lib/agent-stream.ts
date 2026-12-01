export interface AgentStreamEvent {
  type: string;
  delta?: string;
  conversationId?: string;
  messageId?: string;
  [key: string]: unknown;
}

/** Incremental SSE framing: network chunks are not event boundaries. */
export function createSseParser(onData: (data: string) => void, maxEventChars = 8 * 1024 * 1024) {
  let buffer = '';
  let scanOffset = 0;
  let data: string[] = [];
  let eventChars = 0;

  const line = (value: string) => {
    eventChars += value.length;
    if (eventChars > maxEventChars) throw new Error('Agent 流式事件过大，请缩小任务后重试。');
    if (!value) {
      if (data.length) onData(data.join('\n'));
      data = [];
      eventChars = 0;
      return;
    }
    const colon = value.indexOf(':');
    const field = colon < 0 ? value : value.slice(0, colon);
    if (field === 'data') {
      const content = colon < 0 ? '' : value.slice(colon + 1);
      data.push(content.startsWith(' ') ? content.slice(1) : content);
    }
  };

  const drain = (final: boolean) => {
    let start = 0;
    let index = scanOffset;
    for (; index < buffer.length; index++) {
      const char = buffer[index];
      if (char !== '\r' && char !== '\n') continue;
      // A CRLF separator can itself be split across network reads.
      if (char === '\r' && index === buffer.length - 1 && !final) break;
      line(buffer.slice(start, index));
      if (char === '\r' && buffer[index + 1] === '\n') index++;
      start = index + 1;
    }
    buffer = buffer.slice(start);
    scanOffset = index - start;
    if (buffer.length + eventChars > maxEventChars) throw new Error('Agent 流式事件过大，请缩小任务后重试。');
    if (final) {
      if (buffer) line(buffer);
      buffer = '';
      scanOffset = 0;
      line('');
    }
  };

  return {
    push(chunk: string) { buffer += chunk; drain(false); },
    finish() { drain(true); },
  };
}

/** Keep the first token immediate; batch subsequent tokens without reordering tools or revisions. */
export function createAgentDeltaBatcher(
  emit: (event: AgentStreamEvent) => void,
  intervalMs = 32,
  schedule: (callback: () => void, delay: number) => ReturnType<typeof setTimeout> = setTimeout,
  unschedule: (timer: ReturnType<typeof setTimeout>) => void = clearTimeout,
) {
  let pending: AgentStreamEvent | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;

  const flush = () => {
    if (timer !== undefined) unschedule(timer);
    timer = undefined;
    if (pending) {
      const event = pending;
      pending = undefined;
      emit(event);
    }
  };
  const tick = () => {
    timer = undefined;
    if (!pending || cancelled) return;
    const event = pending;
    pending = undefined;
    timer = schedule(tick, intervalMs);
    emit(event);
  };

  return {
    push(event: AgentStreamEvent) {
      if (cancelled) return;
      const isDelta = (event.type === 'text_delta' || event.type === 'thinking_delta') && typeof event.delta === 'string';
      if (!isDelta) { flush(); if (!cancelled) emit(event); return; }
      if (pending && (pending.type !== event.type || pending.messageId !== event.messageId || pending.conversationId !== event.conversationId)) {
        flush();
        if (cancelled) return;
      }
      if (timer === undefined) {
        timer = schedule(tick, intervalMs);
        emit(event);
      } else {
        pending = pending ? { ...pending, delta: pending.delta! + event.delta! } : event;
      }
    },
    flush,
    cancel() { cancelled = true; if (timer !== undefined) unschedule(timer); timer = undefined; pending = undefined; },
  };
}
