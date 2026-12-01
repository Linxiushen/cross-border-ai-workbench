import Link from 'next/link';
import fs from 'node:fs';
import path from 'node:path';
import type { Metadata } from 'next';
import { ResourceHeader } from '@/components/marketing-chrome';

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
    <main className="min-h-screen bg-cream-200">
      <ResourceHeader active="blog" />
      <article className="max-w-3xl mx-auto px-6 py-16">
        <h1 className="text-4xl font-semibold tracking-tight text-ink-900 mb-2">博客</h1>
        <p className="text-ink-500 mb-12">跨境电商 · AI · 工程化实战</p>
        <div className="space-y-8">
          {posts.length === 0 && <div className="text-ink-400">暂无文章</div>}
          {posts.map((p) => (
            <Link key={p.slug} href={`/blog/${p.slug}`} className="material-card block group rounded-[24px] bg-white p-6 transition-shadow hover:shadow-lift">
              <div className="text-xs text-ink-400">{p.date} · {p.author}</div>
              <h2 className="text-xl font-semibold tracking-tight text-ink-900 mt-2 group-hover:text-ink-600">{p.title}</h2>
              <p className="text-ink-600 mt-2">{p.summary}</p>
              <div className="flex gap-2 mt-3">
                {p.tags?.map?.((t) => (
                  <span key={t} className="tone-lavender text-[11px] px-2.5 py-1 text-ink-600 rounded-full">{t}</span>
                ))}
              </div>
            </Link>
          ))}
        </div>
      </article>
    </main>
  );
}
