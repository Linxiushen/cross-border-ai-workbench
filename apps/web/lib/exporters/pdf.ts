/**
 * PDF (.pdf) exporter — render the markdown into a hidden, print-friendly
 * DOM node and rasterise to PDF via `html2pdf.js`. Dynamic import keeps
 * the ~200KB html2canvas + jsPDF combo out of the main chat bundle.
 *
 * We render markdown to HTML inline (a tiny converter, no deps) because
 * pulling `react-markdown` into a non-React context would force us to
 * `renderToString` and still need a markdown→HTML step. The converter
 * here mirrors the docx parser's supported subset.
 */

import { buildFilename } from './filename';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function inlineToHtml(line: string): string {
  let out = escapeHtml(line);
  // images first —— '![alt](url)' 必须在链接规则之前处理，否则 '!' 被当普通字符、图片渲染成坏链接
  // （这就是"导出的 PDF 里没有生成的图"的根因）。资源带 CORS + html2canvas useCORS:true → 能截进 PDF。
  out = out.replace(
    /!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g,
    (_m, alt, u) => `<img src="${u}" alt="${alt}" class="md-img" crossorigin="anonymous" />`,
  );
  // inline code (before bold/italic so backticks don't get touched)
  out = out.replace(/`([^`]+)`/g, (_m, code) => `<code>${code}</code>`);
  // bold
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // italic
  out = out.replace(/(^|\s)\*([^*\n]+)\*(?=\s|$|[.,;:!?])/g, '$1<em>$2</em>');
  // strikethrough
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  // links (after escaping so the URL is already safe)
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, t, u) => `<a href="${u}">${t}</a>`);
  return out;
}

function markdownToHtml(md: string): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;

  const flushParas: string[] = [];
  const flushPara = () => {
    if (flushParas.length === 0) return;
    out.push(`<p>${flushParas.join(' ')}</p>`);
    flushParas.length = 0;
  };

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      flushPara();
      i++;
      continue;
    }

    // Fenced code
    if (/^```/.test(line)) {
      flushPara();
      i++;
      const buf: string[] = [];
      while (i < lines.length && !/^```/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      out.push(`<pre><code>${escapeHtml(buf.join('\n'))}</code></pre>`);
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flushPara();
      out.push('<hr />');
      i++;
      continue;
    }

    // Heading
    const hm = line.match(/^(#{1,6})\s+(.*)$/);
    if (hm) {
      flushPara();
      const level = hm[1].length;
      out.push(`<h${level}>${inlineToHtml(hm[2])}</h${level}>`);
      i++;
      continue;
    }

    // Table
    if (/^\s*\|.+\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[-:\s|]+\|\s*$/.test(lines[i + 1])) {
      flushPara();
      const headerCells = line
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim());
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        rows.push(
          lines[i]
            .trim()
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((c) => c.trim()),
        );
        i++;
      }
      const thead = `<thead><tr>${headerCells.map((c) => `<th>${inlineToHtml(c)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map((r) => `<tr>${r.map((c) => `<td>${inlineToHtml(c)}</td>`).join('')}</tr>`)
        .join('')}</tbody>`;
      out.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      flushPara();
      const buf: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${buf.map(inlineToHtml).join('<br />')}</blockquote>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      flushPara();
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(inlineToHtml(lines[i].replace(/^\s*[-*+]\s+/, '')));
        i++;
      }
      out.push(`<ul>${items.map((it) => `<li>${it}</li>`).join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      flushPara();
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(inlineToHtml(lines[i].replace(/^\s*\d+\.\s+/, '')));
        i++;
      }
      out.push(`<ol>${items.map((it) => `<li>${it}</li>`).join('')}</ol>`);
      continue;
    }

    // Plain paragraph: accumulate consecutive non-blank lines.
    flushParas.push(inlineToHtml(line));
    i++;
  }
  flushPara();

  return out.join('\n');
}

/** Inline CSS — `html2pdf.js` rasterises whatever it sees, so be explicit. */
const PRINT_CSS = `
  .report { box-sizing: border-box; width: 100%; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif; color: #1f1d1a; line-height: 1.65; font-size: 13px; padding: 28px 32px; background: #fffefb; }
  h1, h2, h3, h4, h5, h6 { color: #1f1d1a; font-weight: 600; line-height: 1.25; margin: 1.4em 0 0.5em; }
  h1 { font-size: 1.9em; border-bottom: 1px solid #e9e3d3; padding-bottom: 0.3em; }
  h2 { font-size: 1.5em; border-bottom: 1px solid #f2ecdc; padding-bottom: 0.25em; }
  h3 { font-size: 1.25em; }
  h4 { font-size: 1.1em; }
  h1::before, h2::before, h3::before { content: ''; display: inline-block; width: 4px; height: 0.85em; background: #d97757; margin-right: 8px; vertical-align: -0.05em; border-radius: 2px; }
  p { margin: 0.6em 0; }
  ul, ol { margin: 0.5em 0; padding-left: 1.6em; }
  li { margin: 0.2em 0; }
  blockquote { margin: 0.8em 0; padding: 0.3em 0.9em; border-left: 3px solid #d97757; background: #fbf6ed; color: #4a4337; font-style: italic; }
  code { font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', monospace; font-size: 0.88em; background: #f5efde; padding: 0.1em 0.35em; border-radius: 3px; color: #b85a3a; }
  pre { background: #f8f3e3; border: 1px solid #ece3c8; border-radius: 6px; padding: 0.9em 1em; overflow-x: auto; margin: 0.9em 0; }
  pre code { background: transparent; color: inherit; padding: 0; }
  table { border-collapse: collapse; width: 100%; margin: 0.9em 0; font-size: 0.95em; }
  th, td { border: 1px solid #e9e3d3; padding: 6px 10px; text-align: left; }
  th { background: #faf5e6; font-weight: 600; }
  tr:nth-child(even) td { background: #fdfaf0; }
  hr { border: none; border-top: 1px solid #e9e3d3; margin: 1.4em 0; }
  a { color: #d97757; text-decoration: underline; }
  del { color: #8b8270; }
  strong { color: #161312; }
  img.md-img { max-width: 100%; height: auto; display: block; margin: 0.6em 0; border: 1px solid #e9e3d3; border-radius: 6px; }
`;

/** 等容器内所有 <img> 加载完成(或出错/超时),保证 html2canvas 截图时图片已就位。 */
async function waitForImages(container: HTMLElement): Promise<void> {
  const imgs = Array.from(container.querySelectorAll('img'));
  await Promise.all(
    imgs.map((img) =>
      img.complete && img.naturalWidth > 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            img.addEventListener('load', () => resolve(), { once: true });
            img.addEventListener('error', () => resolve(), { once: true });
            window.setTimeout(() => resolve(), 8000); // 单图超时兜底
          }),
    ),
  );
}

export async function exportPdf(text: string): Promise<void> {
  // html2pdf.js needs `window`; bail gracefully on the server.
  if (typeof window === 'undefined') return;

  const filename = buildFilename(text, 'pdf');
  const html = markdownToHtml(text);

  // html2pdf clones this source into its own temporary rendering container.
  // Keep it detached and free of positioning/negative stacking styles, which
  // would otherwise survive the clone and put the report behind its background.
  const container = document.createElement('div');
  container.style.width = '100%';
  container.style.background = '#fffefb';
  container.innerHTML = `<style>${PRINT_CSS}</style><div class="report">${html}</div>`;

  // 截图前等所有图片加载完(html2canvas 只截已 loaded 的图,否则空白);单图超时兜底,不卡死导出。
  await waitForImages(container);

  const html2pdfMod: any = await import('html2pdf.js');
  const html2pdf = html2pdfMod.default ?? html2pdfMod;
  await html2pdf()
    .from(container)
    .set({
      margin: [10, 10, 10, 10],
      filename,
      image: { type: 'jpeg', quality: 0.95 },
      html2canvas: { scale: 2, useCORS: true, backgroundColor: '#fffefb' },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
      pagebreak: { mode: ['css', 'legacy'], avoid: ['tr', 'pre', 'blockquote', 'h1', 'h2', 'h3', 'img'] },
    })
    .save();
}
