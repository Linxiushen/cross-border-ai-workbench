'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, CircleAlert, Layers3, RefreshCw, Sparkles } from 'lucide-react';
import { Button, Spinner } from '@/components/ui/primitives';
import { checkingGenscape, createGenscapeMonitor } from '@/lib/genscape-connection';

const LINK_CLASS = 'inline-flex min-h-10 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-medium text-ink-600 transition-colors hover:bg-white hover:text-ink-900 focus-visible:outline-none focus-visible:shadow-ringClaude';

/** The embedded app keeps its own origin, credentials, sessions, and model configuration. */
export function GenscapeStudio({ url }: { url: string }) {
  const [connection, setConnection] = useState(checkingGenscape);
  const [frame, setFrame] = useState<'waiting' | 'open' | 'error'>('waiting');
  const [frameVersion, setFrameVersion] = useState(0);
  const monitorRef = useRef<ReturnType<typeof createGenscapeMonitor> | null>(null);

  useEffect(() => {
    const monitor = createGenscapeMonitor(url, window.location.origin, (result) => {
      setConnection(result);
      if (result.status === 'online') setFrame((current) => current === 'waiting' ? 'open' : current);
    });
    monitorRef.current = monitor;
    const onVisibility = () => {
      if (document.hidden) monitor.pause();
      else void monitor.check();
    };
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onVisibility);
      monitor.pause();
      monitorRef.current = null;
    };
  }, [url]);

  function checkConnection() {
    if (frame === 'error') setFrame('waiting');
    void monitorRef.current?.check(true);
  }

  const online = connection.status === 'online';
  const checking = connection.status === 'checking';
  const frameError = frame === 'error';
  const statusLabel = checking ? '检查连接中' : online ? '服务在线' : '服务未连接';

  return (
    <main className="flex h-full min-h-0 min-w-0 flex-col bg-cream-50/50" aria-label="GenScape 创作工作台">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-3">
          <span className="material-card tone-lavender flex h-10 w-10 shrink-0 items-center justify-center rounded-[14px] text-ink-700"><Sparkles size={18} aria-hidden /></span>
          <div className="min-w-0">
            <h1 className="text-sm font-semibold tracking-tight text-ink-900">GenScape Agent</h1>
            <p role="status" className="mt-1 flex items-center gap-1.5 text-[11px] text-ink-500" title={connection.message}>
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${online ? 'bg-emerald-500' : 'bg-ink-300'}`} aria-hidden />{statusLabel}
              {online && <span className="hidden text-ink-400 sm:inline">· 模型与工具在 GenScape 中配置</span>}
            </p>
          </div>
        </div>
        <nav aria-label="画布操作" className="flex max-w-full flex-wrap items-center gap-1">
          <Button type="button" size="sm" variant="secondary" onClick={checkConnection} disabled={checking} className="min-h-10">
            <RefreshCw size={14} className={checking ? 'motion-safe:animate-spin' : ''} aria-hidden />检查连接
          </Button>
          {frame === 'open' && <button type="button" onClick={() => setFrameVersion((current) => current + 1)} disabled={!online} className={`${LINK_CLASS} disabled:opacity-50`}>重新加载画布</button>}
          {url && <a href={url} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>独立窗口<ArrowUpRight size={14} aria-hidden /></a>}
          <Link href="/studio/native" className={LINK_CLASS}><Layers3 size={14} aria-hidden />原生画布</Link>
        </nav>
      </header>

      <div className="flex min-h-0 min-w-0 flex-1 px-2 pb-2 sm:px-3 sm:pb-3">
        {frame === 'open' ? (
          <iframe
            key={frameVersion}
            src={url}
            title="GenScape Agent 创作画布"
            className="h-full min-h-0 w-full flex-1 rounded-[20px] border-0 bg-white"
            allow="tools"
            sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-popups allow-popups-to-escape-sandbox"
            referrerPolicy="no-referrer"
            onError={() => setFrame('error')}
          />
        ) : (
          <section className="material-inset flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-y-auto rounded-[20px] px-5 py-8 sm:p-8" aria-busy={checking}>
            <div className="material-card w-full max-w-md p-6 text-center sm:p-8" role={checking ? undefined : 'alert'}>
              <span className="material-inset mx-auto flex h-12 w-12 items-center justify-center rounded-2xl text-ink-500">
                {checking ? <Spinner size={20} /> : <CircleAlert size={22} aria-hidden />}
              </span>
              <h2 className="mt-5 text-lg font-semibold tracking-tight text-ink-900">{checking ? '正在连接 GenScape' : frameError ? '画布暂时无法显示' : 'GenScape 暂未连接'}</h2>
              <p className="mt-3 break-words text-xs leading-6 text-ink-500">{frameError ? '服务可以连接，但内嵌画布加载失败。请刷新重试，或在独立窗口中打开。' : connection.message}</p>
              {!checking && <div className="mt-6 flex flex-wrap items-center justify-center gap-2"><Button type="button" onClick={checkConnection}><RefreshCw size={14} aria-hidden />重新连接</Button><Link href="/studio/native" className={LINK_CLASS}>打开原生画布<ArrowUpRight size={13} aria-hidden /></Link></div>}
              {!checking && url && <p className="mt-5 break-all font-mono text-[10px] leading-5 text-ink-400">{url}</p>}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
