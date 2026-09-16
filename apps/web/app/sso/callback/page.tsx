'use client';

/**
 * OIDC SSO 回调落地页。后端验签换到本平台 JWT 后 302 跳到这里，token 放在 URL fragment
 * （#accessToken=...&refreshToken=...，fragment 不会进服务端日志）。本页把 token 存入
 * localStorage 后清掉 fragment 再跳进应用。
 */

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { setToken } from '@/lib/api';

export default function SsoCallbackPage() {
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    try {
      const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
      const p = new URLSearchParams(hash);
      const at = p.get('accessToken');
      const rt = p.get('refreshToken');
      if (at) {
        setToken(at, rt);
        // 清掉 fragment，避免 token 残留在地址栏/历史记录
        window.history.replaceState(null, '', '/sso/callback');
        router.replace('/dashboard');
      } else {
        setErr('未收到登录凭据，请重试。');
      }
    } catch {
      setErr('登录处理失败，请重试。');
    }
  }, [router]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-cream-100">
      <div className="text-center">
        {err ? (
          <>
            <div className="text-3xl mb-3">⚠️</div>
            <p className="text-sm text-ink-600">{err}</p>
            <a href="/login" className="text-sm text-claude-600 hover:underline mt-2 inline-block">返回登录</a>
          </>
        ) : (
          <>
            <div className="text-3xl mb-3 animate-pulse">🔐</div>
            <p className="text-sm text-ink-500">正在完成单点登录…</p>
          </>
        )}
      </div>
    </div>
  );
}
