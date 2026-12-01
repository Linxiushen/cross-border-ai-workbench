import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { isPublicGatewayAddress } from '../model-gateway/gateway-http.service';

export type InformationKind = 'feed' | 'video' | 'audio' | 'link';
export interface InformationEntry {
  id: string;
  title: string;
  summary: string;
  url: string;
  publishedAt: string | null;
  mediaUrl?: string;
  mediaKind?: 'video' | 'audio';
}
export interface ParsedFeed { title: string; entries: InformationEntry[] }
export const MAX_FEED_BYTES = 2 * 1024 * 1024;

/** Public URLs only; never accept credentials, local addresses or executable schemes. */
export function informationUrl(raw: string, base?: string): string {
  let url: URL;
  try { url = new URL(raw, base); } catch { throw new BadRequestException('请输入有效的公开 http(s) URL'); }
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!/^https?:$/.test(url.protocol) || url.username || url.password ||
    host === 'localhost' || !host.includes('.') && !isIP(host) || /\.(localhost|local|internal|test|invalid|lan|intranet)$/.test(host) || host.endsWith('.home.arpa') ||
    isIP(host) && !isPublicGatewayAddress(host)) throw new BadRequestException('信息来源必须是公开的 http(s) 地址');
  if (url.href.length > 2000 || /[\x00-\x1f\x7f]/.test(raw)) throw new BadRequestException('来源 URL 太长或包含非法字符');
  url.hash = '';
  return url.href;
}

export function sourceUrl(raw: string): string {
  const url = new URL(informationUrl(raw));
  for (const key of url.searchParams.keys()) {
    if (/^(api[_-]?(key|token)|access[_-]?token|auth[_-]?token|client[_-]?secret|token|auth|authorization|password|secret|signature|key|jwt|x-amz-.*|x-goog-.*)$/i.test(key)) {
      throw new BadRequestException('请使用无需密钥的公开来源，不要在 URL 中填写凭据');
    }
  }
  return url.href;
}

function list(value: any): any[] { return value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]; }
function value(raw: any): string { return typeof raw === 'string' ? raw : typeof raw === 'number' ? String(raw) : typeof raw?.['#text'] === 'string' ? raw['#text'] : ''; }
export function plainText(raw: unknown, limit: number): string {
  return value(raw).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ').replace(/&(?:nbsp|#160);/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/\s+/g, ' ').trim().slice(0, limit);
}
function safeLink(raw: unknown, base: string): string | undefined {
  const input = value(raw).trim();
  if (!input) return undefined;
  try { return informationUrl(input, base); } catch { return undefined; }
}
function date(raw: unknown): string | null {
  const parsed = Date.parse(value(raw));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}
function media(raw: any, base: string): Pick<InformationEntry, 'mediaUrl' | 'mediaKind'> {
  for (const attachment of list(raw)) {
    const type = value(attachment?.mime_type ?? attachment?.['@_type']);
    const kind = type.startsWith('audio/') ? 'audio' : type.startsWith('video/') ? 'video' : undefined;
    const url = safeLink(attachment?.url ?? attachment?.['@_url'], base);
    if (kind && url) return { mediaUrl: url, mediaKind: kind };
  }
  return {};
}
function entries(raw: any[], base: string, format: 'json' | 'atom' | 'rss'): InformationEntry[] {
  const seen = new Set<string>();
  return raw.slice(0, 200).flatMap((item): InformationEntry[] => {
    const atomLinks = list(item?.link);
    const atomLink = atomLinks.find((link) => !link?.['@_rel'] || link?.['@_rel'] === 'alternate');
    const url = format === 'json' ? safeLink(item?.url ?? item?.external_url, base)
      : format === 'atom' ? safeLink(atomLink?.['@_href'], base)
      : safeLink(item?.link, base) ?? (item?.guid?.['@_isPermaLink'] === 'false' ? undefined : safeLink(item?.guid, base));
    if (!url || seen.has(url)) return [];
    seen.add(url);
    const summary = plainText(item?.summary ?? item?.description ?? item?.content_text ?? item?.content_html ?? item?.encoded ?? item?.content, 600);
    const title = plainText(item?.title, 200) || summary.slice(0, 100) || '来源更新';
    const attachments = format === 'json' ? item?.attachments : format === 'atom' ? atomLinks.filter((link) => link?.['@_rel'] === 'enclosure').map((link) => ({ '@_url': link['@_href'], '@_type': link['@_type'] })) : item?.enclosure;
    return [{ id: createHash('sha256').update(url).digest('hex').slice(0, 24), title, summary, url,
      publishedAt: date(item?.date_published ?? item?.published ?? item?.pubDate ?? item?.updated ?? item?.date_modified), ...media(attachments, base) }];
  }).sort((a, b) => (b.publishedAt ? Date.parse(b.publishedAt) : 0) - (a.publishedAt ? Date.parse(a.publishedAt) : 0)).slice(0, 30);
}

export function parseInformationFeed(content: string, url: string): ParsedFeed {
  if (Buffer.byteLength(content) > MAX_FEED_BYTES) throw new BadRequestException('来源内容超过 2 MB 限制');
  const trimmed = content.replace(/^\uFEFF/, '').trim();
  if (trimmed.startsWith('{')) {
    let payload: any;
    try { payload = JSON.parse(trimmed); } catch { throw new BadRequestException('来源 JSON 无法解析'); }
    if (!/^https:\/\/jsonfeed\.org\/version\/(1|1\.1)$/.test(payload?.version) || !Array.isArray(payload.items)) {
      throw new BadRequestException('请提供 JSON Feed 1 或 1.1 格式的地址');
    }
    return { title: plainText(payload.title, 200) || new URL(url).hostname, entries: entries(payload.items, url, 'json') };
  }
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(trimmed)) throw new BadRequestException('不接受含 DTD 或自定义实体的 XML');
  if (XMLValidator.validate(trimmed) !== true) throw new BadRequestException('来源 XML 无法解析');
  let payload: any;
  try {
    payload = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false, parseAttributeValue: false, trimValues: true }).parse(trimmed);
  } catch { throw new BadRequestException('来源 XML 无法解析'); }
  if (payload?.rss?.channel) {
    const channel = payload.rss.channel;
    return { title: plainText(channel.title, 200) || new URL(url).hostname, entries: entries(list(channel.item), url, 'rss') };
  }
  if (payload?.feed) return { title: plainText(payload.feed.title, 200) || new URL(url).hostname, entries: entries(list(payload.feed.entry), url, 'atom') };
  if (payload?.RDF?.item) return { title: plainText(payload.RDF.channel?.title, 200) || new URL(url).hostname, entries: entries(list(payload.RDF.item), url, 'rss') };
  throw new BadRequestException('未识别到 RSS、Atom 或 JSON Feed；请填写订阅地址');
}

/** Discover a declared feed, never execute or embed an arbitrary site's HTML. */
export function discoverInformationFeed(html: string, base: string): string | undefined {
  const markup = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  for (const match of markup.matchAll(/<link\b[^>]{0,4096}>/gi)) {
    const attrs = Object.fromEntries([...match[0].matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)].map((attr) => [attr[1].toLowerCase(), attr[2] ?? attr[3] ?? attr[4]]));
    if (attrs.rel?.toLowerCase().split(/\s+/).includes('alternate') && /^(application\/(rss\+xml|atom\+xml|feed\+json|json))$/i.test(attrs.type || '') && attrs.href) {
      try { return sourceUrl(informationUrl(attrs.href.replace(/&amp;/gi, '&'), base)); } catch { /* Continue to another declared public feed. */ }
    }
  }
  return undefined;
}
