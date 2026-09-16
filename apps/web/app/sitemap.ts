import type { MetadataRoute } from 'next';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000';
const LOCALES = ['zh', 'en'] as const;

export default function sitemap(): MetadataRoute.Sitemap {
  const staticPaths = ['', '/login', '/register', '/blog'];
  const now = new Date();

  let blogPosts: string[] = [];
  try {
    const dir = path.join(process.cwd(), 'content', 'blog');
    const alt = path.join(process.cwd(), '..', '..', 'content', 'blog');
    const root = fs.existsSync(dir) ? dir : fs.existsSync(alt) ? alt : null;
    if (root) blogPosts = fs.readdirSync(root).filter((f) => f.endsWith('.md')).map((f) => `/blog/${f.replace('.md', '')}`);
  } catch {}

  const out: MetadataRoute.Sitemap = [];
  for (const p of [...staticPaths, ...blogPosts]) {
    const altLangs = Object.fromEntries(
      LOCALES.map((l) => [l, `${BASE}${l === 'zh' ? '' : '/en'}${p}`])
    );
    out.push({ url: `${BASE}${p}`, lastModified: now, changeFrequency: 'weekly', priority: p === '' ? 1 : 0.7, alternates: { languages: altLangs } });
    out.push({ url: `${BASE}/en${p}`, lastModified: now, changeFrequency: 'weekly', priority: p === '' ? 0.9 : 0.6, alternates: { languages: altLangs } });
  }
  return out;
}
