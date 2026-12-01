/** Isolated test-provider payloads encoded as the three supported SSE protocols. */
export function gatewayFixtureFrames(payload: any): string {
  const frame = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
  if (payload.status || payload.output) return frame({ type: payload.status === 'incomplete' ? 'response.incomplete' : 'response.completed', response: payload });
  if (Array.isArray(payload.content)) return [
    frame({ type: 'message_start', message: { usage: { input_tokens: 2 } } }),
    ...payload.content.map((block: any, index: number) => frame({ type: 'content_block_start', index, content_block: block })),
    frame({ type: 'message_delta', delta: { stop_reason: payload.stop_reason ?? 'end_turn' }, usage: { output_tokens: 3 } }),
    frame({ type: 'message_stop' }),
  ].join('');
  const choices = (payload.choices ?? []).map((choice: any, index: number) => ({
    index, delta: { ...choice.message, ...(choice.message?.tool_calls ? {
      tool_calls: choice.message.tool_calls.map((call: any, toolIndex: number) => ({ ...call, index: toolIndex })),
    } : {}) }, finish_reason: choice.finish_reason ?? 'stop',
  }));
  return frame({ choices }) + frame({ choices: [], usage: { prompt_tokens: 2, completion_tokens: 3 } }) + 'data: [DONE]\n\n';
}

export function gatewayFixtureResponse(payload: any): Response {
  return new Response(gatewayFixtureFrames(payload), { headers: { 'content-type': 'text/event-stream' } });
}
