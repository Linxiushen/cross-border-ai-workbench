import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';

/**
 * BrowserSessionService —— "computer use" 级浏览器自动化的会话管理层。
 *
 * 设计要点(都是给 RAM 紧张 + 安全考虑的):
 *   - **懒加载**:首次用到才 `import('playwright')` + 起浏览器;没装/起不来 → 优雅报错,不崩 boot。
 *   - **本地或远程**:`BROWSER_CDP_URL` 配了就连远程无头浏览器(Steel/Browserbase/Browserless),
 *     否则本地 `chromium.launch()`。生产强烈建议走远程,别在业务机上跑 Chromium。
 *   - **并发上限 + 空闲回收**:最多 N 个会话(默认 3),空闲 > TTL 自动关,防止把内存吃爆。
 *   - **SSRF 防护**:禁止 agent 把浏览器导向 localhost / 内网 / 云元数据(169.254.169.254 等)。
 *   - **租户隔离**:会话 key = `${tenantId}:${sessionId}`。
 */

export interface BrowserSession {
  key: string;
  browser: any;
  context: any;
  page: any;
  createdAt: number;
  lastUsed: number;
}

export interface PageSnapshot {
  title: string;
  url: string;
  /** 可交互元素(已打 data-ai-ref),agent 用 ref 来点/填 */
  elements: Array<{ ref: string; role: string; type?: string; name: string }>;
  /** 页面可见文本节选 */
  text: string;
}

@Injectable()
export class BrowserSessionService implements OnModuleDestroy {
  private readonly logger = new Logger(BrowserSessionService.name);
  private sessions = new Map<string, BrowserSession>();
  private chromium: any | null = null;
  private sweeper: ReturnType<typeof setInterval>;

  private get maxSessions(): number { return Math.max(1, Number(process.env.BROWSER_MAX_SESSIONS || 3)); }
  private get idleTtlMs(): number { return Math.max(60_000, Number(process.env.BROWSER_IDLE_TTL_MS || 5 * 60_000)); }
  private get headless(): boolean { return process.env.BROWSER_HEADLESS !== 'false'; }
  private get cdpUrl(): string { return process.env.BROWSER_CDP_URL?.trim() || ''; }
  private get navTimeoutMs(): number { return Math.max(5_000, Number(process.env.BROWSER_NAV_TIMEOUT_MS || 30_000)); }

  constructor() {
    this.sweeper = setInterval(() => this.sweepIdle().catch(() => {}), 60_000);
    if (typeof this.sweeper.unref === 'function') this.sweeper.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.sweeper);
    for (const key of [...this.sessions.keys()]) await this.closeSession(key).catch(() => {});
  }

  /** 功能总开关(默认开;关掉则工具直接报"未启用") */
  enabled(): boolean {
    return process.env.BROWSER_AUTOMATION_ENABLED !== 'false';
  }

  /** SSRF / 内网防护 —— 任何导航前都先过这关 */
  assertUrlAllowed(rawUrl: string): void {
    let u: URL;
    try { u = new URL(rawUrl); } catch { throw new Error(`非法 URL:${rawUrl}`); }
    if (!/^https?:$/.test(u.protocol)) throw new Error(`只允许 http/https,拒绝协议:${u.protocol}`);
    const host = u.hostname.toLowerCase();

    const allow = (process.env.BROWSER_ALLOWED_DOMAINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (allow.length && !allow.some((d) => host === d || host.endsWith('.' + d))) {
      throw new Error(`域名不在 BROWSER_ALLOWED_DOMAINS 白名单内:${host}`);
    }
    const blocked: RegExp[] = [
      /^localhost$/, /^127\./, /^0\.0\.0\.0$/, /^10\./, /^192\.168\./, /^169\.254\./,
      /^172\.(1[6-9]|2\d|3[01])\./, /^::1$/, /^\[?::1\]?$/, /^fc00:/i, /^fe80:/i,
      /metadata\.google\.internal/i, /\.internal$/i,
    ];
    if (blocked.some((re) => re.test(host))) throw new Error(`出于安全拒绝访问内网/本机地址:${host}`);
  }

  private async loadChromium(): Promise<any> {
    if (this.chromium) return this.chromium;
    try {
      const pw: any = await import('playwright');
      this.chromium = pw.chromium;
      return this.chromium;
    } catch (e: any) {
      throw new Error(`浏览器自动化未就绪:playwright 未安装(${e?.message ?? e})。请 pnpm 安装 playwright 或配置 BROWSER_CDP_URL 连远程浏览器。`);
    }
  }

  private async connectBrowser(): Promise<any> {
    const chromium = await this.loadChromium();
    if (this.cdpUrl) {
      this.logger.log(`connecting remote browser via CDP`);
      return await chromium.connectOverCDP(this.cdpUrl);
    }
    try {
      return await chromium.launch({ headless: this.headless, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    } catch (e: any) {
      throw new Error(`本地浏览器启动失败:${e?.message ?? e}。可能未安装 Chromium(pnpm exec playwright install chromium),或改用 BROWSER_CDP_URL 连远程浏览器。`);
    }
  }

  async getOrCreate(tenantId: string, sessionId?: string): Promise<BrowserSession> {
    if (!this.enabled()) throw new Error('浏览器自动化未启用(BROWSER_AUTOMATION_ENABLED=false)。');
    const key = `${tenantId}:${sessionId || 'default'}`;
    const existing = this.sessions.get(key);
    if (existing) { existing.lastUsed = Date.now(); return existing; }

    if (this.sessions.size >= this.maxSessions) {
      // 先尝试回收最久未用的
      const oldest = [...this.sessions.values()].sort((a, b) => a.lastUsed - b.lastUsed)[0];
      if (oldest) await this.closeSession(oldest.key).catch(() => {});
      if (this.sessions.size >= this.maxSessions) {
        throw new Error(`浏览器并发已达上限(${this.maxSessions})。请用 browser_close 关掉旧会话后重试。`);
      }
    }

    const browser = await this.connectBrowser();
    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 800 },
      locale: 'en-US',
    });
    context.setDefaultTimeout(this.navTimeoutMs);
    const page = await context.newPage();
    const session: BrowserSession = { key, browser, context, page, createdAt: Date.now(), lastUsed: Date.now() };
    this.sessions.set(key, session);
    this.logger.log(`browser session created: ${key} (total ${this.sessions.size})`);
    return session;
  }

  async closeFor(tenantId: string, sessionId?: string): Promise<boolean> {
    return this.closeSession(`${tenantId}:${sessionId || 'default'}`);
  }

  private async closeSession(key: string): Promise<boolean> {
    const s = this.sessions.get(key);
    if (!s) return false;
    this.sessions.delete(key);
    try { await s.context.close(); } catch {}
    try { await s.browser.close(); } catch {}
    this.logger.log(`browser session closed: ${key} (remaining ${this.sessions.size})`);
    return true;
  }

  private async sweepIdle(): Promise<void> {
    const now = Date.now();
    for (const s of [...this.sessions.values()]) {
      if (now - s.lastUsed > this.idleTtlMs) await this.closeSession(s.key).catch(() => {});
    }
  }

  /**
   * 给当前页所有可交互元素打 `data-ai-ref` 并收集快照。
   * agent 拿到 ref 列表后,用 ref 来 click/type —— 比让它猜 CSS selector 稳得多。
   */
  async snapshot(page: any, maxElements = 80): Promise<PageSnapshot> {
    return await page.evaluate((max: number) => {
      const sel = 'a,button,input,textarea,select,[role=button],[role=link],[role=tab],[role=checkbox],[role=menuitem],[role=switch],[onclick]';
      const els = Array.from(document.querySelectorAll(sel));
      const out: Array<{ ref: string; role: string; type?: string; name: string }> = [];
      let i = 0;
      for (const el of els) {
        if (i >= max) break;
        const e = el as HTMLElement;
        const rect = e.getBoundingClientRect();
        const st = window.getComputedStyle(e);
        if (rect.width < 1 || rect.height < 1 || st.visibility === 'hidden' || st.display === 'none' || (e as any).disabled) continue;
        const ref = 'e' + i;
        e.setAttribute('data-ai-ref', ref);
        const role = e.getAttribute('role') || e.tagName.toLowerCase();
        const name = (
          (e as HTMLElement).innerText ||
          (e as any).value ||
          e.getAttribute('aria-label') ||
          e.getAttribute('placeholder') ||
          e.getAttribute('title') ||
          e.getAttribute('name') ||
          ''
        ).toString().replace(/\s+/g, ' ').trim().slice(0, 80);
        out.push({ ref, role, type: (e as any).type || undefined, name });
        i++;
      }
      const text = ((document.body && (document.body as HTMLElement).innerText) || '')
        .replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000);
      return { title: document.title, url: location.href, elements: out, text };
    }, maxElements);
  }

  stats() {
    return {
      enabled: this.enabled(),
      mode: this.cdpUrl ? 'remote-cdp' : 'local-chromium',
      headless: this.headless,
      active: this.sessions.size,
      maxSessions: this.maxSessions,
      idleTtlMs: this.idleTtlMs,
    };
  }
}
