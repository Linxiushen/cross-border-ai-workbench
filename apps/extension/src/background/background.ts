/**
 * Neptune.AI Extension - Background Service Worker (MV3)
 * 职责:
 *  - 管理 access token (chrome.storage.local)
 *  - 给 content script 提供 fetch 代理（绕过 CORS）
 *  - 接 chrome.runtime.onMessage 通信
 */

export {};

const API_BASE = 'http://localhost:3001/api/v1';

interface Tokens { accessToken?: string; refreshToken?: string; }

async function getTokens(): Promise<Tokens> {
  return new Promise((resolve) =>
    chrome.storage.local.get(['accessToken', 'refreshToken'], (r) => resolve(r as Tokens)),
  );
}

async function setTokens(t: Tokens) {
  return new Promise<void>((resolve) => chrome.storage.local.set(t, () => resolve()));
}

async function callApi(path: string, init: RequestInit = {}) {
  const { accessToken } = await getTokens();
  return fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...init.headers,
    },
  }).then(async (r) => {
    const text = await r.text();
    try { return { ok: r.ok, status: r.status, body: JSON.parse(text) }; }
    catch { return { ok: r.ok, status: r.status, body: text }; }
  });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      switch (msg.type) {
        case 'login': {
          const r = await callApi('/auth/login', { method: 'POST', body: JSON.stringify(msg.payload) });
          if (r.ok) await setTokens({ accessToken: r.body.accessToken, refreshToken: r.body.refreshToken });
          sendResponse(r);
          return;
        }
        case 'logout':
          await setTokens({ accessToken: undefined, refreshToken: undefined });
          sendResponse({ ok: true });
          return;
        case 'whoami': {
          const r = await callApi('/auth/me');
          sendResponse(r);
          return;
        }
        case 'addToWatchlist': {
          // 占位：把 ASIN/关键词存到本地，等用户登录后批量发送
          const arr = (await chrome.storage.local.get(['watchlist'])).watchlist || [];
          arr.push({ ...msg.payload, addedAt: Date.now() });
          await chrome.storage.local.set({ watchlist: arr });
          sendResponse({ ok: true, count: arr.length });
          return;
        }
        case 'apiFetch': {
          const r = await callApi(msg.path, msg.init);
          sendResponse(r);
          return;
        }
        default:
          sendResponse({ ok: false, error: 'unknown message type' });
      }
    } catch (e: any) {
      sendResponse({ ok: false, error: e?.message ?? 'error' });
    }
  })();
  return true; // async response
});

chrome.runtime.onInstalled.addListener(() => {
  // eslint-disable-next-line no-console
  console.log('[Neptune] extension installed');
});
