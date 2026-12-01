const DEFAULT_GENSCAPE_URL = 'http://localhost:3033';

/** Deployment-owned URL only; never take the application target from a request. */
export function getGenscapeConfig(): { url: string; iframeUrl: string } {
  const value = process.env.GENSCAPE_BASE_URL?.trim() || DEFAULT_GENSCAPE_URL;
  try {
    const parsed = new URL(value);
    const authority = value.match(/^https?:\/\/([^/?#]*)/i)?.[1];
    if (
      !['http:', 'https:'].includes(parsed.protocol)
      || !authority
      || authority.includes('@')
      || parsed.username
      || parsed.password
      || parsed.pathname !== '/'
      || value.includes('?')
      || value.includes('#')
      || /[\u0000-\u001f\u007f\\]/.test(value)
    ) {
      throw new Error();
    }
    return { url: parsed.origin, iframeUrl: `${parsed.origin}/canvas` };
  } catch {
    throw new Error('Genscape 服务地址配置无效，请检查部署配置。');
  }
}
