'use client';

/**
 * MarkdownContent — renders GitHub Flavored Markdown for assistant chat bubbles.
 *
 * Design goals:
 *  - GFM tables / task lists / autolinks / strikethrough.
 *  - Cream / ink / claude-orange tokens — hand-styled via a `components={...}` map
 *    so we don't need to pull in @tailwindcss/typography or define a `prose-claude`
 *    global. (The phantom `prose-claude` class was a no-op anyway.)
 *  - Streaming-safe: parser re-runs on every text_delta. We memoize the rendered
 *    React tree keyed on (text, streaming) so identical strings short-circuit.
 *  - While streaming, we append a blinking '▌' cursor inline so the typing
 *    affordance survives the switch from `whitespace-pre-wrap` to markdown.
 *  - Tables: horizontal scroll on small screens via `overflow-x-auto` wrapper,
 *    matching the existing table-card-stack vibe (compact, ink/cream borders).
 *  - Code blocks: cream-100 background, ink-900 text, mono — light-weight
 *    presentation; no syntax-highlighting library bundled (we accent
 *    inline `code` with claude-orange instead, keeping the chat chunk lean).
 */

import { memo, useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface MarkdownContentProps {
  text: string;
  /** True while SSE deltas are still arriving — appends a blinking cursor. */
  streaming?: boolean;
}

// ── component map: all assistant-side markdown nodes get cream/ink/claude tokens ──
const components: Components = {
  // Headings — serif, claude-orange accent rule below h1/h2 for a "report" feel.
  h1: ({ children, ...props }) => (
    <h1
      {...props}
      className="font-serif text-2xl text-ink-900 mt-6 mb-3 pb-2 border-b border-claude-orange/40 leading-tight"
    >
      {children}
    </h1>
  ),
  h2: ({ children, ...props }) => (
    <h2
      {...props}
      className="font-serif text-xl text-ink-900 mt-6 mb-2.5 pb-1.5 border-b border-cream-400 leading-tight"
    >
      {children}
    </h2>
  ),
  h3: ({ children, ...props }) => (
    <h3 {...props} className="font-serif text-lg text-ink-900 mt-5 mb-2 leading-snug">
      {children}
    </h3>
  ),
  h4: ({ children, ...props }) => (
    <h4 {...props} className="font-medium text-base text-ink-900 mt-4 mb-1.5">
      {children}
    </h4>
  ),
  h5: ({ children, ...props }) => (
    <h5 {...props} className="font-medium text-sm text-ink-800 mt-3 mb-1 uppercase tracking-wider">
      {children}
    </h5>
  ),
  h6: ({ children, ...props }) => (
    <h6 {...props} className="font-medium text-xs text-ink-700 mt-3 mb-1 uppercase tracking-wider">
      {children}
    </h6>
  ),

  // Paragraphs — base reading rhythm.
  p: ({ children, ...props }) => (
    <p {...props} className="my-2.5 text-ink-900 text-[15px] leading-relaxed">
      {children}
    </p>
  ),

  // Links — claude-orange underlined, opens in new tab for safety.
  a: ({ children, href, ...props }) => (
    <a
      {...props}
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="text-claude-orange underline decoration-claude-orange/40 hover:decoration-claude-orange underline-offset-2 break-words"
    >
      {children}
    </a>
  ),

  // Images (e.g. agent-embedded 生成图) — 大图预览 + 一键下载（资产已配 CORS，blob 直存）。
  // 用 <span className="block"> 包裹：markdown 图常被放进 <p>，避免 <div> 嵌进 <p> 的非法结构。
  img: ({ src, alt }) => {
    const url = typeof src === 'string' ? src : '';
    if (!url) return null;
    const onDownload = async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        const obj = URL.createObjectURL(blob);
        let name = '';
        try { name = decodeURIComponent(new URL(url).pathname.split('/').pop() || ''); } catch { /* ignore */ }
        const a = document.createElement('a');
        a.href = obj;
        a.download = /\.[a-z0-9]{2,5}$/i.test(name) ? name : 'neptune-image.png';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(obj), 1000);
      } catch {
        window.open(url, '_blank', 'noopener');
      }
    };
    return (
      <span className="block my-3">
        <a href={url} target="_blank" rel="noreferrer noopener" title="点击查看大图" className="block">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt={alt ?? ''} className="max-w-full max-h-[28rem] rounded-lg border border-cream-400 shadow-soft" />
        </a>
        <button
          type="button"
          onClick={onDownload}
          className="mt-1.5 inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs text-ink-600 bg-cream-100 border border-cream-300 hover:bg-cream-200 hover:text-ink-900 transition-colors"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </svg>
          下载图片
        </button>
      </span>
    );
  },

  // Inline + block code. ReactMarkdown collapses inline vs. fenced via the
  // presence of a className like `language-xxx` on <code>.
  code: ({ className, children, ...props }) => {
    const isBlock = /language-/.test(className ?? '');
    if (isBlock) {
      // Block code is wrapped by <pre> below; keep this lean.
      return (
        <code className={`${className ?? ''} font-mono text-[13px] text-ink-900`} {...props}>
          {children}
        </code>
      );
    }
    return (
      <code
        className="font-mono text-[0.9em] bg-cream-200 text-claude-700 px-1.5 py-0.5 rounded border border-cream-300"
        {...props}
      >
        {children}
      </code>
    );
  },
  pre: ({ children, ...props }) => (
    <pre
      {...props}
      className="my-3 p-3 bg-cream-100 border border-cream-400 rounded-lg overflow-x-auto text-[13px] leading-relaxed font-mono text-ink-900"
    >
      {children}
    </pre>
  ),

  // Lists — proper spacing + nested support.
  ul: ({ children, ...props }) => (
    <ul {...props} className="my-2.5 ml-5 list-disc marker:text-ink-400 space-y-1 text-[15px] text-ink-900">
      {children}
    </ul>
  ),
  ol: ({ children, ...props }) => (
    <ol {...props} className="my-2.5 ml-5 list-decimal marker:text-ink-400 space-y-1 text-[15px] text-ink-900">
      {children}
    </ol>
  ),
  li: ({ children, ...props }) => (
    <li {...props} className="leading-relaxed">
      {children}
    </li>
  ),

  // Blockquote — claude-orange left bar, cream background.
  blockquote: ({ children, ...props }) => (
    <blockquote
      {...props}
      className="my-3 border-l-4 border-claude-orange/60 bg-cream-50 pl-4 pr-3 py-2 italic text-ink-700"
    >
      {children}
    </blockquote>
  ),

  // Horizontal rule — subtle.
  hr: (props) => <hr {...props} className="my-6 border-t border-cream-400" />,

  // Tables — wrapped in overflow-x-auto, striped rows, ink borders.
  table: ({ children, ...props }) => (
    <div className="my-3 -mx-1 overflow-x-auto rounded-lg border border-ink-100 bg-white">
      <table {...props} className="w-full text-[13px] border-collapse">
        {children}
      </table>
    </div>
  ),
  thead: ({ children, ...props }) => (
    <thead {...props} className="bg-cream-100 border-b border-ink-100 text-ink-700">
      {children}
    </thead>
  ),
  tbody: ({ children, ...props }) => (
    <tbody {...props} className="[&_tr:nth-child(even)]:bg-cream-50/60">
      {children}
    </tbody>
  ),
  tr: ({ children, ...props }) => (
    <tr {...props} className="border-b border-ink-100/60 last:border-b-0">
      {children}
    </tr>
  ),
  th: ({ children, style, ...props }) => (
    <th
      {...props}
      style={style}
      className="text-left py-2 px-3 font-medium text-ink-700 whitespace-nowrap"
    >
      {children}
    </th>
  ),
  td: ({ children, style, ...props }) => (
    <td {...props} style={style} className="py-2 px-3 text-ink-800 align-top leading-relaxed">
      {children}
    </td>
  ),

  // Emphasis.
  strong: ({ children, ...props }) => (
    <strong {...props} className="font-semibold text-ink-900">
      {children}
    </strong>
  ),
  em: ({ children, ...props }) => (
    <em {...props} className="italic text-ink-800">
      {children}
    </em>
  ),
  del: ({ children, ...props }) => (
    <del {...props} className="line-through text-ink-400">
      {children}
    </del>
  ),

  // Task list items (GFM). remark-gfm emits <li> with `checked: boolean | null`
  // and an <input type="checkbox" disabled> as first child — react-markdown
  // renders the checkbox automatically; we just style spacing.
  input: ({ type, checked, ...props }) => {
    if (type === 'checkbox') {
      return (
        <input
          type="checkbox"
          checked={checked ?? false}
          readOnly
          disabled
          className="mr-2 accent-claude-orange align-middle"
          {...props}
        />
      );
    }
    return <input type={type} {...props} />;
  },
};

// 防御性清理：万一模型把注入的内部脚手架([Tool chain hint] / [Plan — …] 等)流式吐出来，
// 前端渲染前也抹掉（后端落库已清，这里保证"流式中也绝不显示"）。只删已知内部标记，不动正文。
function stripScaffolding(text: string): string {
  if (!text) return text;
  return text
    .replace(/\n*\[Tool chain hint\][\s\S]*$/gi, '')
    .replace(/\n*\[Plan[\s—-][\s\S]*?(?=\n\n|$)/gi, '')
    .replace(/^[ \t]*(observed|declared)[ \t]*→.*$/gim, '')
    .replace(/^[ \t]*\(These are hints, not requirements[^\n]*$/gim, '');
}

function MarkdownContentImpl({ text, streaming }: MarkdownContentProps) {
  // Append a trailing cursor only while streaming so the typing affordance
  // (previously the `<span className="animate-pulse">▌</span>` after raw text)
  // is preserved. We render it as a span outside the markdown so it doesn't
  // disturb table/code-fence parsing mid-stream.
  const clean = useMemo(() => stripScaffolding(text), [text]);
  const body = useMemo(
    () => (
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} skipHtml>
        {clean}
      </ReactMarkdown>
    ),
    [clean],
  );

  return (
    <div className="markdown-body text-ink-900 text-[15px] leading-relaxed break-words">
      {body}
      {streaming && (
        <span className="inline-block align-baseline animate-pulse text-claude-orange ml-0.5">▌</span>
      )}
    </div>
  );
}

export const MarkdownContent = memo(MarkdownContentImpl);
