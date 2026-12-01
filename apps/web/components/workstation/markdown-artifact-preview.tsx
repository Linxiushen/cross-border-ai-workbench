'use client';

import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/** Loaded only when a Markdown deliverable is actually previewed. Raw HTML is
 * discarded; image references never trigger arbitrary remote image requests. */
export default function MarkdownArtifactPreview({ text }: { text: string }) {
  return (
    <div className="min-w-0 break-words text-sm leading-7 text-ink-700 [&_h1]:mb-4 [&_h1]:text-2xl [&_h1]:font-semibold [&_h2]:mb-3 [&_h2]:mt-6 [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:mb-2 [&_h3]:mt-4 [&_h3]:font-semibold [&_p]:my-3 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-auto [&_pre]:rounded-xl [&_pre]:bg-cream-100 [&_pre]:p-3 [&_code]:font-mono [&_code]:text-xs [&_table]:block [&_table]:overflow-auto [&_td]:border [&_td]:border-cream-300 [&_td]:p-2 [&_th]:border [&_th]:border-cream-300 [&_th]:p-2">
      <ReactMarkdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={{
          img: ({ alt }) => <span className="text-xs text-ink-400">[图片引用：{alt || '查看已关联的素材'}]</span>,
          a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">{children}</a>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
