/**
 * (app) 段的加载骨架 —— Suspense / 路由切换时显示,避免闪白屏。
 */
export default function AppLoading() {
  return (
    <div className="p-8 max-w-5xl mx-auto animate-pulse">
      <div className="h-7 w-48 rounded-lg bg-cream-300" />
      <div className="mt-3 h-4 w-72 rounded bg-cream-200" />
      <div className="mt-8 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="h-32 rounded-xl bg-cream-200 border border-cream-300" />
        ))}
      </div>
    </div>
  );
}
