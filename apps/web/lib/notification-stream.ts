export interface NotificationStreamEvent {
  event: string;
  data: string;
}

/** Parse named SSE events without assuming that network reads end at a line. */
export function createNotificationSseParser(
  emit: (event: NotificationStreamEvent) => void,
  maxEventChars = 512 * 1024,
) {
  let buffer = '';
  let scanOffset = 0;
  let event = 'message';
  let data: string[] = [];
  let eventChars = 0;

  const line = (value: string) => {
    eventChars += value.length;
    if (eventChars > maxEventChars) throw new Error('Notification event is too large');
    if (!value) {
      if (data.length) emit({ event, data: data.join('\n') });
      event = 'message';
      data = [];
      eventChars = 0;
      return;
    }
    const colon = value.indexOf(':');
    const field = colon < 0 ? value : value.slice(0, colon);
    const raw = colon < 0 ? '' : value.slice(colon + 1);
    const content = raw.startsWith(' ') ? raw.slice(1) : raw;
    if (field === 'event') event = content || 'message';
    if (field === 'data') data.push(content);
  };

  const drain = (final: boolean) => {
    let start = 0;
    let index = scanOffset;
    for (; index < buffer.length; index++) {
      const char = buffer[index];
      if (char !== '\r' && char !== '\n') continue;
      if (char === '\r' && index === buffer.length - 1 && !final) break;
      line(buffer.slice(start, index));
      if (char === '\r' && buffer[index + 1] === '\n') index++;
      start = index + 1;
    }
    buffer = buffer.slice(start);
    scanOffset = index - start;
    if (buffer.length + eventChars > maxEventChars) throw new Error('Notification event is too large');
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

/** The bearer token stays in a header, outside URLs and proxy access logs. */
export async function consumeNotificationStream(
  token: string,
  signal: AbortSignal,
  onEvent: (event: NotificationStreamEvent) => void,
  fetchStream: typeof fetch = fetch,
): Promise<void> {
  if (signal.aborted) return;
  const response = await fetchStream('/api/v1/notifications/stream', {
    headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' },
    cache: 'no-store',
    signal,
  });
  if (signal.aborted) {
    await response.body?.cancel().catch(() => {});
    return;
  }
  if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Notification stream unavailable (${response.status})`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = createNotificationSseParser((event) => {
    if (!signal.aborted) onEvent(event);
  });
  let completed = false;
  let cancellation: Promise<void> | undefined;
  const cancelReader = () => {
    cancellation ??= reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancelReader, { once: true });
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (signal.aborted) break;
      if (done) {
        completed = true;
        parser.push(decoder.decode());
        parser.finish();
        break;
      }
      parser.push(decoder.decode(value, { stream: true }));
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    signal.removeEventListener('abort', cancelReader);
    if (!completed) cancelReader();
    await cancellation;
    reader.releaseLock();
  }
}
