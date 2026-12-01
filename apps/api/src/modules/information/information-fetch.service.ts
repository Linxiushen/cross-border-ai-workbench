import { BadGatewayException, Injectable } from '@nestjs/common';
import { GatewayHttpService } from '../model-gateway/gateway-http.service';
import { discoverInformationFeed, MAX_FEED_BYTES, parseInformationFeed, sourceUrl, type ParsedFeed } from './feed-parser';

export interface InformationFetchResult extends ParsedFeed { url: string; etag: string | null; lastModified: string | null; notModified?: boolean }

@Injectable()
export class InformationFetchService {
  constructor(private readonly http: GatewayHttpService) {}

  async fetch(raw: string, cached?: { etag: string | null; lastModified: string | null }): Promise<InformationFetchResult> {
    return this.load(sourceUrl(raw), cached, true);
  }

  private async load(raw: string, cached: { etag: string | null; lastModified: string | null } | undefined, discover: boolean): Promise<InformationFetchResult> {
    const url = new URL(raw);
    const headers: Record<string, string> = { accept: 'application/rss+xml, application/atom+xml, application/feed+json, application/json, text/xml, text/html;q=0.5', 'user-agent': 'LinkFox-Information/1.0' };
    const cachedEtag = cacheHeader(cached?.etag ?? null, 500);
    const cachedModified = cacheHeader(cached?.lastModified ?? null, 200);
    if (cachedEtag) headers['if-none-match'] = cachedEtag;
    if (cachedModified) headers['if-modified-since'] = cachedModified;
    const response = await this.http.request(`${url.origin}${url.pathname}`, {
      publicOnly: true, query: new URLSearchParams(url.searchParams), headers, timeoutMs: 15_000,
    });
    const etag = cacheHeader(response.headers.get('etag'), 500);
    const lastModified = cacheHeader(response.headers.get('last-modified'), 200);
    if (response.status === 304 && cached && (headers['if-none-match'] || headers['if-modified-since'])) {
      await response.body?.cancel();
      return { url: raw, title: '', entries: [], etag: etag ?? cachedEtag, lastModified: lastModified ?? cachedModified, notModified: true };
    }
    if (!response.ok) { await response.body?.cancel(); throw new BadGatewayException(`来源暂不可用（HTTP ${response.status}）`); }
    const declaredSize = Number(response.headers.get('content-length'));
    if (declaredSize > MAX_FEED_BYTES) { await response.body?.cancel(); throw new BadGatewayException('来源内容超过 2 MB 限制'); }
    const reader = response.body?.getReader();
    if (!reader) throw new BadGatewayException('来源返回空内容');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        size += next.value.byteLength;
        if (size > MAX_FEED_BYTES) throw new BadGatewayException('来源内容超过 2 MB 限制');
        chunks.push(next.value);
      }
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    const content = Buffer.concat(chunks).toString('utf8');
    if (discover && (/text\/html/i.test(response.headers.get('content-type') || '') || /^\s*<!doctype html|^\s*<html/i.test(content))) {
      const feed = discoverInformationFeed(content, raw);
      if (!feed) throw new BadGatewayException('网页没有声明订阅源。请提供 RSS / Atom / JSON Feed，或选择链接卡片');
      return this.load(feed, undefined, false);
    }
    return { ...parseInformationFeed(content, raw), url: raw, etag, lastModified };
  }
}

function cacheHeader(value: string | null, max: number): string | null {
  return value && value.length <= max && !/[\x00-\x1f\x7f]/.test(value) ? value : null;
}
