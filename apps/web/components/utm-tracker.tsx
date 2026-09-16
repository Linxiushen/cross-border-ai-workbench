'use client';

import { useEffect } from 'react';

const VISITOR_KEY = 'neptune.visitor_id';
const ATTRIB_KEY = 'neptune.first_touch_attrib';

function uuid(): string {
  return ([1e7] as any + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, (c: any) =>
    (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16),
  );
}

/**
 * UTM Tracker — 嵌入到 RootLayout
 *
 * 落地页加载时：
 *   1. 给访客发一个 visitor_id（持久 cookie），跨页面跟踪
 *   2. 第一次到达时把 UTM 参数 + referer + landing path 存进 localStorage（first touch attribution）
 *   3. 通过 /api/v1/attribution/track 上报 'landing' 事件
 *
 * 后续转化（signup / first_chat / first_purchase）会带 first_touch 给后端做归因
 */
export function UTMTracker() {
  useEffect(() => {
    let visitorId = localStorage.getItem(VISITOR_KEY);
    if (!visitorId) {
      visitorId = uuid();
      localStorage.setItem(VISITOR_KEY, visitorId);
    }

    // 抓 UTM 参数
    const sp = new URLSearchParams(window.location.search);
    const utmSource = sp.get('utm_source') ?? undefined;
    const utmMedium = sp.get('utm_medium') ?? undefined;
    const utmCampaign = sp.get('utm_campaign') ?? undefined;
    const utmContent = sp.get('utm_content') ?? undefined;

    // first-touch：只在第一次有 UTM 时存
    let attrib: any = null;
    try { attrib = JSON.parse(localStorage.getItem(ATTRIB_KEY) ?? 'null'); } catch {}
    if (!attrib && utmSource) {
      attrib = {
        visitorId,
        utmSource, utmMedium, utmCampaign, utmContent,
        referer: document.referrer || undefined,
        landingPath: window.location.pathname,
        capturedAt: Date.now(),
      };
      localStorage.setItem(ATTRIB_KEY, JSON.stringify(attrib));
    }

    // 上报 landing
    if (utmSource || !attrib) {
      fetch('/api/v1/attribution/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          visitorId,
          event: 'landing',
          utmSource, utmMedium, utmCampaign, utmContent,
          referer: document.referrer,
          landingPath: window.location.pathname,
        }),
      }).catch(() => {});
    }
  }, []);

  return null;
}
