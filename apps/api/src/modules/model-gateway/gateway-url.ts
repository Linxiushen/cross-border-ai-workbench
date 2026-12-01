/** Base URLs may already contain /v1 or a reverse-proxy prefix. */
export function gatewayUrl(baseUrl: string, suffix: 'models' | 'chat/completions' | 'messages' | 'responses'): string {
  const base = baseUrl.replace(/\/+$/, '');
  return `${base}${/\/v\d+(?:beta\d*)?(?:\/openai)?$/.test(new URL(base).pathname) ? '' : '/v1'}/${suffix}`;
}
