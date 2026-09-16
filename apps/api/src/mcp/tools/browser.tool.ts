import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { MCPTool, MCPToolContext, MCPToolDefinition, MCPToolResult } from '../mcp.types';
import { BrowserSessionService, PageSnapshot } from '../../modules/browser/browser-session.service';
import { StorageService } from '../../modules/storage/storage.service';

/**
 * "Computer use" 级浏览器自动化的 MCP 工具集 —— DOM/accessibility 驱动(不靠视觉坐标)。
 *
 * 典型一轮:browser_navigate(开页,拿到元素 ref 列表)→ browser_click / browser_type(用 ref 操作)
 * → 页面变化后自动回一份新快照 → agent 继续决策 → browser_close 收尾。
 *
 * 用途锁定**开放网络**(竞品独立站 / TikTok·Temu / 社媒 / 测评站 / 填表单);
 * Amazon 数据继续走 SP-API,别拿浏览器硬爬(反爬+账号风险)。
 *
 * 安全:每次导航过 SSRF 白/黑名单;会话有并发上限与空闲回收(见 BrowserSessionService)。
 */

/**
 * 推一帧"实时画面"给前端(SSE)。截图缩放压缩成 jpeg data URL —— 只走 ctx.emit 给 UI 直播,
 * **不进 tool 的 output**,所以绝不回灌给模型、不烧上下文。截帧失败静默忽略,不影响主流程。
 */
async function emitFrame(ctx: MCPToolContext, page: any, sessionId: string | undefined, action: string, snap?: PageSnapshot) {
  if (!ctx.emit) return;
  try {
    const buf: Buffer = await page.screenshot({ type: 'jpeg', quality: 40 });
    ctx.emit({
      type: 'browser_frame',
      sessionId: sessionId || 'default',
      url: snap?.url ?? (await page.url()),
      title: snap?.title ?? '',
      action,
      image: `data:image/jpeg;base64,${buf.toString('base64')}`,
    });
  } catch {
    /* 截帧失败不影响动作本身 */
  }
}

/** 把快照压成给 LLM 看的紧凑结构(控制 token) */
function fmtSnapshot(s: PageSnapshot) {
  return {
    title: s.title,
    url: s.url,
    interactiveElements: s.elements,   // [{ ref, role, type, name }]
    visibleText: s.text,
    _hint: '用 ref(如 "e3")调 browser_click / browser_type 操作元素;页面变了再 browser_snapshot 重新拿 ref。',
  };
}

// ════════════════════════════════════════════════════════════════
// browser_navigate
// ════════════════════════════════════════════════════════════════
@Injectable()
export class BrowserNavigateTool implements MCPTool {
  constructor(private readonly browser: BrowserSessionService) {}

  readonly definition: MCPToolDefinition = {
    name: 'browser_navigate',
    description:
      '打开/跳转到一个网页(真·无头浏览器)。返回页面标题、URL、可交互元素列表(每个带 ref)和可见文本。用于到开放网络上做任务:竞品独立站/社媒/测评站调研、填表单、查信息。⚠ 不要用来爬 Amazon(走 SP-API)。',
    avgDurationSec: 8,
    preferredTier: 'sonnet',
    complexity: 'medium',
    input_schema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '要打开的完整网址(http/https)' },
        session_id: { type: 'string', description: '会话 id(可选,默认 default;多任务并行时用不同 id 隔离)' },
      },
      required: ['url'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    this.browser.assertUrlAllowed(String(input.url));
    const s = await this.browser.getOrCreate(ctx.tenantId, input.session_id);
    await s.page.goto(String(input.url), { waitUntil: 'domcontentloaded' });
    await s.page.waitForTimeout(600);
    const snap = await this.browser.snapshot(s.page);
    await emitFrame(ctx, s.page, input.session_id, 'navigate', snap);
    return {
      output: fmtSnapshot(snap),
      provenance: { source: 'real', confidence: 0.95, freshness: new Date().toISOString(), note: '真实浏览器实时抓取的页面状态。' },
    };
  }
}

// ════════════════════════════════════════════════════════════════
// browser_snapshot
// ════════════════════════════════════════════════════════════════
@Injectable()
export class BrowserSnapshotTool implements MCPTool {
  constructor(private readonly browser: BrowserSessionService) {}

  readonly definition: MCPToolDefinition = {
    name: 'browser_snapshot',
    description: '重新读取当前页(滚动/异步加载/操作后)→ 返回最新的可交互元素 ref 列表 + 可见文本。点了/填了之后想拿新 ref 时用。',
    avgDurationSec: 2,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: { session_id: { type: 'string', description: '会话 id(可选)' } },
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const s = await this.browser.getOrCreate(ctx.tenantId, input.session_id);
    const snap = await this.browser.snapshot(s.page);
    await emitFrame(ctx, s.page, input.session_id, 'snapshot', snap);
    return { output: fmtSnapshot(snap), provenance: { source: 'real', confidence: 0.95, freshness: new Date().toISOString() } };
  }
}

// ════════════════════════════════════════════════════════════════
// browser_click
// ════════════════════════════════════════════════════════════════
@Injectable()
export class BrowserClickTool implements MCPTool {
  constructor(private readonly browser: BrowserSessionService) {}

  readonly definition: MCPToolDefinition = {
    name: 'browser_click',
    description: '点击页面上的一个元素(用 browser_navigate/browser_snapshot 返回的 ref,如 "e3")。点完自动回一份新页面快照。',
    avgDurationSec: 4,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: '元素 ref(来自快照,如 "e3")' },
        session_id: { type: 'string', description: '会话 id(可选)' },
      },
      required: ['ref'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const s = await this.browser.getOrCreate(ctx.tenantId, input.session_id);
    const ref = String(input.ref);
    try {
      await s.page.click(`[data-ai-ref="${ref}"]`, { timeout: 10_000 });
    } catch (e: any) {
      throw new Error(`点击 ${ref} 失败(元素可能已不在/被遮挡,先 browser_snapshot 重新拿 ref):${e?.message ?? e}`);
    }
    await s.page.waitForTimeout(700);
    const snap = await this.browser.snapshot(s.page);
    await emitFrame(ctx, s.page, input.session_id, 'click', snap);
    return { output: { clicked: ref, ...fmtSnapshot(snap) }, provenance: { source: 'real', confidence: 0.9, freshness: new Date().toISOString() } };
  }
}

// ════════════════════════════════════════════════════════════════
// browser_type
// ════════════════════════════════════════════════════════════════
@Injectable()
export class BrowserTypeTool implements MCPTool {
  constructor(private readonly browser: BrowserSessionService) {}

  readonly definition: MCPToolDefinition = {
    name: 'browser_type',
    description: '往输入框/文本域里输入文字(用 ref 指定)。可选 submit=true 输入后回车提交(常用于搜索框)。输入完自动回新快照。',
    avgDurationSec: 4,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: '输入框元素 ref' },
        text: { type: 'string', description: '要输入的文字' },
        submit: { type: 'boolean', description: '输入后是否回车提交(默认 false)' },
        session_id: { type: 'string', description: '会话 id(可选)' },
      },
      required: ['ref', 'text'],
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const s = await this.browser.getOrCreate(ctx.tenantId, input.session_id);
    const ref = String(input.ref);
    try {
      await s.page.fill(`[data-ai-ref="${ref}"]`, String(input.text), { timeout: 10_000 });
    } catch (e: any) {
      throw new Error(`在 ${ref} 输入失败(可能不是输入框/已失效,先 browser_snapshot):${e?.message ?? e}`);
    }
    if (input.submit) {
      await s.page.press(`[data-ai-ref="${ref}"]`, 'Enter').catch(() => {});
      await s.page.waitForLoadState('domcontentloaded').catch(() => {});
    }
    await s.page.waitForTimeout(700);
    const snap = await this.browser.snapshot(s.page);
    await emitFrame(ctx, s.page, input.session_id, 'type', snap);
    return { output: { typedInto: ref, submitted: !!input.submit, ...fmtSnapshot(snap) }, provenance: { source: 'real', confidence: 0.9, freshness: new Date().toISOString() } };
  }
}

// ════════════════════════════════════════════════════════════════
// browser_screenshot —— 截当前页,传到对象存储返回 URL(不把 base64 塞进上下文)
// ════════════════════════════════════════════════════════════════
@Injectable()
export class BrowserScreenshotTool implements MCPTool {
  constructor(
    private readonly browser: BrowserSessionService,
    private readonly storage: StorageService,
  ) {}

  readonly definition: MCPToolDefinition = {
    name: 'browser_screenshot',
    description: '给当前页面截图,上传后返回图片 URL(可再交给 vision_analyze 让模型"看"这张图,做合规点评/竞品视觉拆解)。',
    avgDurationSec: 5,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: {
        full_page: { type: 'boolean', description: '是否整页长截图(默认 false,只截可视区)' },
        session_id: { type: 'string', description: '会话 id(可选)' },
      },
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const s = await this.browser.getOrCreate(ctx.tenantId, input.session_id);
    const buf: Buffer = await s.page.screenshot({ fullPage: !!input.full_page, type: 'jpeg', quality: 70 });
    const key = `browser-shots/${ctx.tenantId}/${ctx.conversationId ?? 'c'}-${Date.now()}-${randomUUID().slice(0, 8)}.jpg`;
    const { publicUrl } = await this.storage.putObject({ key, body: buf, contentType: 'image/jpeg' });
    const pageUrl = await s.page.url();
    if (ctx.emit) {
      ctx.emit({ type: 'browser_frame', sessionId: input.session_id || 'default', url: pageUrl, title: '', action: 'screenshot', image: `data:image/jpeg;base64,${buf.toString('base64')}` });
    }
    return {
      output: { screenshot_url: publicUrl, page_url: pageUrl, full_page: !!input.full_page },
      artifacts: [{ kind: 'image', url: publicUrl }],
      provenance: { source: 'real', confidence: 1, freshness: new Date().toISOString(), note: '真实浏览器截图。' },
    };
  }
}

// ════════════════════════════════════════════════════════════════
// browser_close
// ════════════════════════════════════════════════════════════════
@Injectable()
export class BrowserCloseTool implements MCPTool {
  constructor(private readonly browser: BrowserSessionService) {}

  readonly definition: MCPToolDefinition = {
    name: 'browser_close',
    description: '关闭一个浏览器会话,释放资源。任务做完务必调一次(尤其多会话并行时)。',
    avgDurationSec: 1,
    preferredTier: 'haiku',
    complexity: 'low',
    input_schema: {
      type: 'object',
      properties: { session_id: { type: 'string', description: '会话 id(可选,默认 default)' } },
    },
  };

  async execute(input: any, ctx: MCPToolContext): Promise<MCPToolResult> {
    const closed = await this.browser.closeFor(ctx.tenantId, input.session_id);
    return { output: { closed, session_id: input.session_id || 'default' } };
  }
}

/** 批量注册用 */
export const BROWSER_TOOLS = [
  BrowserNavigateTool,
  BrowserSnapshotTool,
  BrowserClickTool,
  BrowserTypeTool,
  BrowserScreenshotTool,
  BrowserCloseTool,
] as const;
