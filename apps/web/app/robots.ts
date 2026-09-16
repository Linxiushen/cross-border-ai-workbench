import type { MetadataRoute } from 'next';

const BASE = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/blog', '/blog/*', '/login', '/register'],
        disallow: ['/api/', '/chat', '/dashboard', '/settings/', '/studio', '/workflows'],
      },
    ],
    sitemap: `${BASE}/sitemap.xml`,
  };
}
