import { describe, it, expect, afterEach, afterAll } from 'vitest';
import { BrowserSessionService } from './browser-session.service';

/**
 * SSRF 防护是浏览器自动化最关键的安全边界 —— 锁死:公网放行、内网/本机/元数据拦截、
 * 非 http(s) 协议拒绝、allowlist 生效。assertUrlAllowed 是纯逻辑,直接单测。
 */
describe('BrowserSessionService.assertUrlAllowed (SSRF guard)', () => {
  const svc = new BrowserSessionService();
  afterEach(() => { delete process.env.BROWSER_ALLOWED_DOMAINS; });
  afterAll(() => svc.onModuleDestroy());

  it('放行公网 https/http', () => {
    expect(() => svc.assertUrlAllowed('https://example.com/path?q=1')).not.toThrow();
    expect(() => svc.assertUrlAllowed('http://shop.example.co.uk')).not.toThrow();
  });

  it('拦截 localhost / 回环', () => {
    expect(() => svc.assertUrlAllowed('http://localhost:3000')).toThrow();
    expect(() => svc.assertUrlAllowed('http://127.0.0.1/x')).toThrow();
  });

  it('拦截内网网段 + 云元数据', () => {
    expect(() => svc.assertUrlAllowed('http://10.0.0.5')).toThrow();
    expect(() => svc.assertUrlAllowed('http://192.168.1.1')).toThrow();
    expect(() => svc.assertUrlAllowed('http://172.16.0.1')).toThrow();
    expect(() => svc.assertUrlAllowed('http://169.254.169.254/latest/meta-data/')).toThrow();
  });

  it('拒绝非 http(s) 协议', () => {
    expect(() => svc.assertUrlAllowed('file:///etc/passwd')).toThrow();
    expect(() => svc.assertUrlAllowed('ftp://x.com')).toThrow();
    expect(() => svc.assertUrlAllowed('not a url')).toThrow();
  });

  it('配了 allowlist 则只放行白名单(含子域)', () => {
    process.env.BROWSER_ALLOWED_DOMAINS = 'example.com, foo.org';
    expect(() => svc.assertUrlAllowed('https://example.com')).not.toThrow();
    expect(() => svc.assertUrlAllowed('https://sub.example.com/x')).not.toThrow();
    expect(() => svc.assertUrlAllowed('https://evil.com')).toThrow();
  });
});
