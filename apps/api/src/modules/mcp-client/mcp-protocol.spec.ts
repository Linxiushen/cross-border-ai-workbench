import { describe, it, expect } from 'vitest';
import { assertPublicHttpUrl, McpClientError } from './mcp-protocol';

describe('assertPublicHttpUrl (SSRF guard)', () => {
  it('放行公网 http(s) URL', () => {
    expect(() => assertPublicHttpUrl('https://mcp.deepwiki.com/mcp')).not.toThrow();
    expect(() => assertPublicHttpUrl('http://example.com:8080/mcp')).not.toThrow();
  });
  it('拒绝非 http(s) 协议', () => {
    for (const u of ['file:///etc/passwd', 'ftp://x/y', 'ws://x/y']) {
      expect(() => assertPublicHttpUrl(u)).toThrow(McpClientError);
    }
  });
  it('拒绝 localhost / 内网 / 回环 / 链路本地', () => {
    for (const u of [
      'http://localhost/mcp',
      'http://127.0.0.1/mcp',
      'http://10.1.2.3/mcp',
      'http://192.168.0.10/mcp',
      'http://172.16.5.5/mcp',
      'http://169.254.169.254/latest/meta-data', // AWS metadata
      'http://[::1]/mcp',
      'http://foo.internal/mcp',
      'http://bar.local/mcp',
    ]) {
      expect(() => assertPublicHttpUrl(u), u).toThrow(McpClientError);
    }
  });
  it('拒绝非法 URL', () => {
    expect(() => assertPublicHttpUrl('not a url')).toThrow(McpClientError);
  });
});
