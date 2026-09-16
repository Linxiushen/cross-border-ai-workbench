import fs from 'node:fs';
import path from 'node:path';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';

function findContentDir(): string | null {
  const candidates = [
    path.join(process.cwd(), '..', '..', 'content', 'blog'),
    path.join(process.cwd(), 'content', 'blog'),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function parseFrontmatter(raw: string): { meta: any; body: string } {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) return { meta: {}, body: raw };
  const meta: any = {};
  for (const line of m[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const k = line.slice(0, idx).trim();
    let v: any = line.slice(idx + 1).trim();
    if (v.startsWith('[') && v.endsWith(']')) v = v.slice(1, -1).split(',').map((s: string) => s.trim());
    meta[k] = v;
  }
  return { meta, body: m[2] };
}

function renderMarkdown(md: string): string {
  // 极简 markdown → HTML（不引入额外依赖）
  return md
    .replace(/^### (.*)$/gm, '<h3>$1</h3>')
    .replace(/^## (.*)$/gm, '<h2>$1</h2>')
    .replace(/^# (.*)$/gm, '<h1>$1</h1>')
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')
    .replace(/^\| (.+?) \|$/gm, (_, cells) => `<tr>${cells.split('|').map((c: string) => `<td>${c.trim()}</td>`).join('')}</tr>`)
    .replace(/^- (.+)$/gm, '<li>$1</li>')
    .split('\n\n')
    .map((p) => p.startsWith('<') ? p : `<p>${p}</p>`)
    .join('\n');
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const dir = findContentDir();
  if (!dir) return { title: 'Not found' };
  const file = path.join(dir, `${slug}.md`);
  if (!fs.existsSync(file)) return { title: 'Not found' };
  const { meta } = parseFrontmatter(fs.readFileSync(file, 'utf8'));
  return {
    title: `${meta.title} — Neptune.AI Blog`,
    description: meta.summary ?? meta.title,
    openGraph: { title: meta.title, description: meta.summary, type: 'article' },
  };
}

export default async function BlogPost({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const dir = findContentDir();
  if (!dir) notFound();
  const file = path.join(dir, `${slug}.md`);
  if (!fs.existsSync(file)) notFound();

  const raw = fs.readFileSync(file, 'utf8');
  const { meta, body } = parseFrontmatter(raw);
  const html = renderMarkdown(body);

  return (
    <main className="min-h-screen">
      <nav className="border-b border-cream-400/60">
        <div className="max-w-3xl mx-auto px-6 py-5 flex items-center justify-between">
          <Link href="/" className="font-serif text-xl">Neptune.AI</Link>
          <Link href="/blog" className="text-sm text-ink-500 hover:text-ink-900">← 博客</Link>
        </div>
      </nav>
      <article className="max-w-2xl mx-auto px-6 py-16">
        <div className="text-xs text-ink-400 mb-2">{meta.date} · {meta.author}</div>
        <h1 className="font-serif text-4xl text-ink-900 leading-tight">{meta.title}</h1>
        <p className="text-lg text-ink-600 mt-4 italic">{meta.summary}</p>
        <div
          className="mt-10 text-ink-800 leading-relaxed [&_h2]:font-serif [&_h2]:text-2xl [&_h2]:mt-10 [&_h2]:mb-3 [&_h3]:font-serif [&_h3]:text-xl [&_h3]:mt-8 [&_p]:my-4 [&_a]:text-claude-600 [&_a]:underline [&_code]:bg-cream-200 [&_code]:px-1 [&_code]:rounded [&_table]:w-full [&_table]:my-6 [&_td]:py-2 [&_td]:px-3 [&_td]:border-b [&_td]:border-cream-200 [&_li]:list-disc [&_li]:ml-6"
          dangerouslySetInnerHTML={{ __html: html }}
        />
        <div className="mt-16 p-6 bg-cream-200/60 rounded-xl border border-cream-400 text-center">
          <p className="text-ink-700 mb-3">读到这里了？试试 Neptune.AI</p>
          <Link href="/register" className="px-6 py-2 bg-ink-900 hover:bg-ink-800 text-cream-50 rounded-md">
            免费开始 · 送 5000 积分
          </Link>
        </div>
      </article>
    </main>
  );
}
