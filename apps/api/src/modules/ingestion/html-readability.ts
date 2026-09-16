/**
 * 极简 HTML → plain text readability extractor.
 *
 * 算法（基础版 Mozilla Readability 的思路）:
 *   1. 去 <script>/<style>/<nav>/<footer>/<aside>/<header>/<form> 整块
 *   2. 找文本密度最高的 <article> / <main> / <div role="main"> / <body>
 *   3. 段落级抓 <p> / <li> / <h1-h6>，按出现顺序合并
 *   4. 解 HTML entities + 折叠空白
 *
 * 不用 cheerio / jsdom（避免依赖）—— 用正则切，对良好结构 HTML 有效；
 * 对 SPA / JS-render 内容无效（那种情况需要 headless browser）。
 */

const BLOCK_TAGS_TO_REMOVE = ['script', 'style', 'nav', 'footer', 'aside', 'header', 'form', 'iframe', 'noscript', 'svg'];
const TITLE_RE = /<title[^>]*>([\s\S]*?)<\/title>/i;
const META_DESC_RE = /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i;

export interface ReadabilityResult {
  title: string | null;
  description: string | null;
  text: string;
  wordCount: number;
}

export function extractReadable(html: string): ReadabilityResult {
  // 1. 抽 title / description
  const titleMatch = html.match(TITLE_RE);
  const title = titleMatch ? decodeEntities(stripTags(titleMatch[1])).trim().slice(0, 200) : null;
  const descMatch = html.match(META_DESC_RE);
  const description = descMatch ? decodeEntities(descMatch[1]).trim().slice(0, 500) : null;

  // 2. 去 block tags
  let body = html;
  for (const tag of BLOCK_TAGS_TO_REMOVE) {
    body = body.replace(new RegExp(`<${tag}[\\s\\S]*?<\\/${tag}>`, 'gi'), '');
  }

  // 3. 优先抓 main content container
  const mainBlock = pickMainBlock(body) ?? body;

  // 4. 抓段落
  const segments: string[] = [];
  const paragraphTags = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'blockquote', 'pre'];
  for (const tag of paragraphTags) {
    const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'gi');
    let m: RegExpExecArray | null;
    while ((m = re.exec(mainBlock)) !== null) {
      const text = decodeEntities(stripTags(m[1])).trim();
      if (text.length >= 10) segments.push(text);
    }
  }

  // 5. 如果段落抓得太少，fallback 去整块 strip
  let text = segments.join('\n\n');
  if (text.length < 100) {
    text = decodeEntities(stripTags(mainBlock));
    text = text.replace(/\s+/g, ' ').trim();
  }

  const wordCount = text.split(/\s+/).filter(Boolean).length;
  return { title, description, text, wordCount };
}

function pickMainBlock(html: string): string | null {
  // 找 <article> / <main> 优先；多个的话取最长的
  const candidates = [
    ...html.matchAll(/<article[^>]*>([\s\S]*?)<\/article>/gi),
    ...html.matchAll(/<main[^>]*>([\s\S]*?)<\/main>/gi),
    ...html.matchAll(/<div[^>]+role=["']main["'][^>]*>([\s\S]*?)<\/div>/gi),
  ];
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b[1].length - a[1].length);
  return candidates[0][1];
}

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, ' ');
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(parseInt(code, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCharCode(parseInt(code, 16)));
}
