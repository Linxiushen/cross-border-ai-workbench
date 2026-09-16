'use client';

/**
 * 全局错误边界 —— 连 root layout 都崩了时的最后兜底（必须自带 html/body）。
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="zh-CN">
      <body style={{ margin: 0, fontFamily: 'system-ui, sans-serif', background: '#FAF9F5', color: '#1F1E1D' }}>
        <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <div style={{ textAlign: 'center', maxWidth: 420 }}>
            <div style={{ fontSize: 44 }}>⚠️</div>
            <h1 style={{ fontSize: 22, margin: '12px 0 4px' }}>服务暂时不可用</h1>
            <p style={{ fontSize: 14, color: '#6B6862' }}>页面遇到严重错误。请刷新重试,若持续出现请稍后再来。</p>
            <button
              onClick={reset}
              style={{ marginTop: 20, padding: '10px 20px', background: '#1F1E1D', color: '#FDFCF8', border: 'none', borderRadius: 8, cursor: 'pointer', fontSize: 14 }}
            >
              刷新重试
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
