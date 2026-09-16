import Link from 'next/link';
import fs from 'node:fs';
import path from 'node:path';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Neptune.AI 博客 — 跨境电商 AI 洞察',
  description: '关于跨境电商、AI agent、出海运营的实战文章',
  openGraph: { title: 'Neptune.AI Blog', type: 'website' },
};

interface PostMeta {
  slug: string;
  title: string;
  date: string;
  author: string;
  summary: string;
  tags: string[];
}

function loadPosts(): PostMeta[] {
  const dir = path.join(process.cwd(), '..', '..', 'content', 'blog');
  const alt = path.join(process.cwd(), 'content', 'blog');
  const root = fs.existsSync(dir) ? dir : fs.existsSync(alt) ? alt : null;
  if (!root) return [];
  return fs.readdirSync(root)
    .filter((f) => f.endsWith('.md'))
    .map((f) => {
      const slug = f.replace('.md', '');
      const raw = fs.readFileSync(path.join(root, f), 'utf8');
      const meta = parseFrontmatter(raw);
      return { slug, ...meta } as PostMeta;
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

function parseFrontmatter(raw: string): Omit<PostMeta, 'slug'> {
  const m = raw.match(/^---\n([\s\S]*?)\n---/);
  const def = { title: 'Untitled', date: '', author: '', summary: '', tags: [] as string[] };
  if (!m) return def;
  const out: any = { ...def };
  for (const line of m[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim();
    let val: any = line.slice(idx + 1).trim();
    if (val.startsWith('[') && val.endsWith(']')) {
      val = val.slice(1, -1).split(',').map((s: string) => s.trim());
    }
    out[key] = val;
  }
  return out;
}

export default function BlogIndex() {
  const posts = loadPosts();
  return (
    <main className="min-h-screen">
      <nav className="border-b border-cream-400/60">
        <div className="max-w-4xl mx-auto px-6 py-5 flex items-center justify-between">
          <Link href="/" className="font-serif text-xl">Neptune.AI</Link>
          <div className="flex gap-2 text-sm">
            <Link href="/login" className="px-4 py-2 text-ink-700">登录</Link>
            <Link href="/register" className="px-4 py-2 bg-claude-500 text-white rounded-md">免费注册</Link>
          </div>
        </div>
      </nav>
      <article className="max-w-3xl mx-auto px-6 py-16">
        <h1 className="font-serif text-4xl text-ink-900 mb-2">博客</h1>
        <p className="text-ink-500 mb-12">跨境电商 · AI · 工程化实战</p>
        <div className="space-y-8">
          {posts.length === 0 && <div className="text-ink-400">暂无文章</div>}
          {posts.map((p) => (
            <Link key={p.slug} href={`/blog/${p.slug}`} className="block group">
              <div className="text-xs text-ink-400">{p.date} · {p.author}</div>
              <h2 className="font-serif text-2xl text-ink-900 mt-1 group-hover:text-claude-600">{p.title}</h2>
              <p className="text-ink-600 mt-2">{p.summary}</p>
              <div className="flex gap-2 mt-3">
                {p.tags?.map?.((t) => (
                  <span key={t} className="text-[11px] px-2 py-0.5 bg-cream-200 text-ink-600 rounded">{t}</span>
                ))}
              </div>
            </Link>
          ))}
        </div>
      </article>
    </main>
  );
}
