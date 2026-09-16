'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { request, getToken } from '@/lib/api';

/**
 * use-presence —— 自动 join / heartbeat / leave + SSE 订阅
 *
 * 用法:
 *   const { viewers } = usePresence('workflow', workflowId);
 *
 * 行为:
 *   - mount 时: 用 crypto.randomUUID() 生成 sessionId，POST /presence/join
 *   - 每 15s: POST /presence/heartbeat
 *   - SSE: GET /presence/stream?...&access_token=  推 join/leave/snapshot
 *   - unmount / 标签页关闭: 用 sendBeacon 发 leave，保证退出可达
 *
 * 容错:
 *   - 没登录 / 没 token → 直接当成空人群（不抛错）
 *   - 网络抖动 → SSE 会自动重连（EventSource 的天然行为）
 *   - leave 没送到 → 后端 30s purge stale 兜底
 */

const HEARTBEAT_MS = 15_000;

export interface PresenceViewer {
  sessionId: string;
  userId: string;
  userEmail: string;
  joinedAt: string;
  lastHeartbeatAt: string;
}

export interface UsePresenceResult {
  /** 当前观察者（已按 userId 去重后的列表也提供） */
  viewers: PresenceViewer[];
  /** 按 userId 去重，多 tab 只算一人 */
  uniqueViewers: PresenceViewer[];
  /** 自己的 sessionId（debug 用） */
  sessionId: string | null;
  /** SSE 连接状态 */
  connected: boolean;
}

function genSessionId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  // 极少数老浏览器兜底
  return `s-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function dedupeByUser(viewers: PresenceViewer[]): PresenceViewer[] {
  const seen = new Map<string, PresenceViewer>();
  for (const v of viewers) {
    const prev = seen.get(v.userId);
    if (!prev || new Date(v.joinedAt) < new Date(prev.joinedAt)) {
      seen.set(v.userId, v);
    }
  }
  return Array.from(seen.values()).sort(
    (a, b) => new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime(),
  );
}

export function usePresence(
  resourceType: 'workflow' | 'prompt' | 'scan',
  resourceId: string | null | undefined,
): UsePresenceResult {
  const [viewers, setViewers] = useState<PresenceViewer[]>([]);
  const [connected, setConnected] = useState(false);
  const sessionIdRef = useRef<string | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const heartbeatRef = useRef<any>(null);
  const leftRef = useRef(false);

  // ---- helpers ----
  const sendJoin = useCallback(
    async (sessionId: string) => {
      if (!resourceId) return;
      try {
        const res = await request<{ viewers: PresenceViewer[] }>('/presence/join', {
          method: 'POST',
          body: JSON.stringify({ resourceType, resourceId, sessionId }),
        });
        setViewers(res.viewers ?? []);
      } catch {
        // 没登录或网络挂掉 —— 容忍
      }
    },
    [resourceType, resourceId],
  );

  const sendHeartbeat = useCallback(async (sessionId: string) => {
    try {
      await request('/presence/heartbeat', {
        method: 'POST',
        body: JSON.stringify({ sessionId }),
      });
    } catch {
      // tolerate
    }
  }, []);

  const sendLeave = useCallback((sessionId: string) => {
    if (leftRef.current) return;
    leftRef.current = true;
    // 优先用 sendBeacon —— pagehide / unmount 时浏览器只对 beacon 给保证
    const url = '/api/v1/presence/leave';
    const body = JSON.stringify({ sessionId });
    const token = getToken();
    try {
      if (typeof navigator !== 'undefined' && 'sendBeacon' in navigator) {
        // Beacon 不能加 Authorization header；接受失败回退到 fetch
        const blob = new Blob([body], { type: 'application/json' });
        const ok = navigator.sendBeacon(url, blob);
        if (ok && !token) return;
      }
      // fetch 兜底 —— keepalive 让请求在 unload 时也尽量发出
      fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body,
        keepalive: true,
      }).catch(() => {});
    } catch {
      // tolerate
    }
  }, []);

  // ---- effect: join + heartbeat + leave ----
  useEffect(() => {
    if (!resourceId) return;
    leftRef.current = false;
    const sessionId = genSessionId();
    sessionIdRef.current = sessionId;

    sendJoin(sessionId);
    heartbeatRef.current = setInterval(() => {
      sendHeartbeat(sessionId);
    }, HEARTBEAT_MS);

    const onPageHide = () => sendLeave(sessionId);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);

    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
      if (heartbeatRef.current) clearInterval(heartbeatRef.current);
      heartbeatRef.current = null;
      sendLeave(sessionId);
    };
  }, [resourceId, sendJoin, sendHeartbeat, sendLeave]);

  // ---- effect: SSE ----
  useEffect(() => {
    if (!resourceId) return;
    const token = getToken();
    if (!token) return; // 没登录就不订阅

    const url = `/api/v1/presence/stream?resourceType=${encodeURIComponent(
      resourceType,
    )}&resourceId=${encodeURIComponent(resourceId)}&access_token=${encodeURIComponent(token)}`;
    const es = new EventSource(url);
    esRef.current = es;

    es.addEventListener('ready', () => setConnected(true));
    es.addEventListener('snapshot', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data);
        setViewers(data.viewers ?? []);
      } catch {
        // ignore
      }
    });
    es.addEventListener('join', (ev) => {
      try {
        const evt = JSON.parse((ev as MessageEvent).data);
        setViewers((prev) => {
          if (prev.some((v) => v.sessionId === evt.sessionId)) return prev;
          return [
            ...prev,
            {
              sessionId: evt.sessionId,
              userId: evt.userId,
              userEmail: evt.userEmail,
              joinedAt: new Date(evt.ts).toISOString(),
              lastHeartbeatAt: new Date(evt.ts).toISOString(),
            },
          ];
        });
      } catch {
        // ignore
      }
    });
    es.addEventListener('leave', (ev) => {
      try {
        const evt = JSON.parse((ev as MessageEvent).data);
        setViewers((prev) => prev.filter((v) => v.sessionId !== evt.sessionId));
      } catch {
        // ignore
      }
    });
    es.onerror = () => {
      setConnected(false);
      // EventSource 会自己重连，不主动 close
    };

    return () => {
      es.close();
      esRef.current = null;
      setConnected(false);
    };
  }, [resourceType, resourceId]);

  return {
    viewers,
    uniqueViewers: dedupeByUser(viewers),
    sessionId: sessionIdRef.current,
    connected,
  };
}
