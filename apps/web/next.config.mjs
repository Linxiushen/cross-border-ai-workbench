import withBundleAnalyzer from '@next/bundle-analyzer';

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Keep production verification separate from a running development server.
  distDir: process.env.LINKFOX_NEXT_DIST_DIR || '.next',
  // standalone is for Docker prod (Linux) — disable on Windows where the
  // symlink-copy step EPERMs. Re-enable in CI/Linux build.
  output: process.platform === 'win32' ? undefined : 'standalone',
  transpilePackages: ['@linkfox/shared'],
  experimental: {
    // 客户端路由缓存:已访问过的路由在窗口内回访秒进
    staleTimes: { dynamic: 30, static: 180 },
    // 让大体积库按需 tree-shake — 显著降低 dev 编译时间
    // NOTE: keep this list to packages actually imported in source. date-fns
    // was here historically but is no longer used anywhere in apps/web —
    // listing unused packages here is harmless but adds noise.
    optimizePackageImports: [
      'lucide-react',
      'recharts',
      '@xyflow/react',
    ],
  },
  // Modularize legacy barrel imports so individual components are picked up
  // directly even when a consumer writes `import { X } from 'pkg'`. Only
  // applied to packages that are NOT already covered by optimizePackageImports
  // and that ship per-file ESM entries.
  modularizeImports: {
    'lucide-react': {
      transform: 'lucide-react/dist/esm/icons/{{kebabCase member}}',
      preventFullImport: true,
    },
  },
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: 'picsum.photos' },
      { protocol: 'https', hostname: '**.amazonaws.com' },
      { protocol: 'http', hostname: 'localhost', port: '9000' },
      { protocol: 'http', hostname: 'localhost' },
    ],
  },
  async rewrites() {
    return [
      {
        source: '/api/v1/:path*',
        destination: `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'}/api/v1/:path*`,
      },
    ];
  },
};

// Bundle analyzer wraps the config so that `ANALYZE=true next build` emits
// .next/analyze/{client,nodejs,edge}.html reports. Set ANALYZE=true in env
// (or use the `analyze` npm script) to enable. No effect on normal builds.
const withAnalyzer = withBundleAnalyzer({
  enabled: process.env.ANALYZE === 'true',
  openAnalyzer: false,
});

export default withAnalyzer(nextConfig);
