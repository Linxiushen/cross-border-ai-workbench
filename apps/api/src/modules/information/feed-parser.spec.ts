import { describe, expect, it } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { discoverInformationFeed, informationUrl, MAX_FEED_BYTES, parseInformationFeed, plainText, sourceUrl } from './feed-parser';

const base = 'https://news.example.com/updates/feed.xml';

describe('information URLs and feed parser', () => {
  it.each([
    'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hello',
    'http://localhost/feed', 'http://localhost./feed', 'http://service.local/feed', 'http://router.lan/feed', 'http://example.home.arpa/feed',
    'http://169.254.169.254/latest', 'http://127.1/feed', 'http://2130706433/feed', 'http://0x7f000001/feed',
    'http://10.0.0.2/feed', 'http://192.168.1.1/feed', 'http://[::1]/feed', 'http://[::ffff:127.0.0.1]/feed',
    'http://[2001:db8::1]/feed', 'https://user:private@news.example.com/feed', 'https://news.example.com/\nfeed',
  ])('rejects an executable, private, credentialed or malformed source %s', value => {
    expect(() => informationUrl(value)).toThrow(BadRequestException);
  });

  it('accepts public hosts and resolves only safe relative links, removing fragments', () => {
    expect(informationUrl('../entry#section', base)).toBe('https://news.example.com/entry');
    expect(informationUrl('https://8.8.8.8/news')).toBe('https://8.8.8.8/news');
    expect(informationUrl('https://[2606:4700:4700::1111]/news')).toContain('2606:4700:4700::1111');
    expect(() => informationUrl(`https://news.example.com/${'x'.repeat(2000)}`)).toThrow(/URL/);
  });

  it.each(['api_key', 'api-key', 'api%5Fkey', 'APIKEY', 'access_token', 'api_token', 'auth-token', 'token', 'authorization', 'password', 'client_secret', 'key', 'jwt', 'X-Amz-Signature', 'x-goog-signature'])('rejects embedded credentials named %s', key => {
    expect(() => sourceUrl(`https://news.example.com/feed?${key}=private-value`)).toThrow(/凭据/);
  });

  it('preserves ordinary public filters and does not decode URL data into executable schemes', () => {
    expect(sourceUrl('https://news.example.com/feed?category=AI&page=2#discard')).toBe('https://news.example.com/feed?category=AI&page=2');
    expect(() => informationUrl('javascript%3Aalert(1)')).toThrow();
  });

  it('parses RSS, plain text, dates, deduplication and safe enclosures', () => {
    const parsed = parseInformationFeed(`<?xml version="1.0"?><rss version="2.0"><channel><title>AI &amp; Commerce</title>
      <item><title><![CDATA[<b>Older</b>]]></title><link>/older</link><pubDate>Wed, 11 Nov 2026 00:00:00 GMT</pubDate><description><![CDATA[<style>secret-style</style><script>execute()</script><p>Useful <b>news</b></p>]]></description><enclosure url="https://media.example.com/episode.mp3" type="audio/mpeg"/></item>
      <item><title>Newer</title><link>/newer#ignored</link><pubDate>Thu, 12 Nov 2026 00:00:00 GMT</pubDate><enclosure url="http://127.0.0.1/private.mp4" type="video/mp4"/></item>
      <item><title>Duplicate</title><link>/newer</link></item>
      <item><title>Malicious</title><link>javascript:alert(1)</link></item>
      <item><title>Opaque GUID</title><guid isPermaLink="false">https://news.example.com/not-a-link</guid></item>
    </channel></rss>`, base);
    expect(parsed.title).toBe('AI & Commerce');
    expect(parsed.entries.map(entry => entry.title)).toEqual(['Newer', 'Older']);
    expect(parsed.entries[0].mediaUrl).toBeUndefined();
    expect(parsed.entries[1]).toMatchObject({ summary: 'Useful news', publishedAt: '2026-11-11T00:00:00.000Z', mediaUrl: 'https://media.example.com/episode.mp3', mediaKind: 'audio' });
    expect(parsed.entries[1].id).toMatch(/^[a-f0-9]{24}$/);
  });

  it('parses namespaced Atom links and video enclosures without treating self as the article', () => {
    const parsed = parseInformationFeed(`<feed xmlns="http://www.w3.org/2005/Atom"><title>Model Releases</title><entry><title>New model</title>
      <link rel="self" href="https://news.example.com/api/entry"/><link rel="alternate" href="/release"/>
      <link rel="enclosure" href="https://media.example.com/demo.mp4" type="video/mp4"/>
      <updated>2026-11-11T08:00:00+08:00</updated><summary type="html">&lt;p&gt;Shipping now&lt;/p&gt;</summary></entry></feed>`, base);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]).toMatchObject({ url: 'https://news.example.com/release', summary: 'Shipping now', mediaKind: 'video', mediaUrl: 'https://media.example.com/demo.mp4', publishedAt: '2026-11-11T00:00:00.000Z' });
  });

  it('supports RSS 1.0 RDF and permalink GUID fallback', () => {
    const parsed = parseInformationFeed(`<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><channel><title>Research</title></channel><item><title>Paper</title><guid>https://news.example.com/paper</guid></item></rdf:RDF>`, base);
    expect(parsed.entries[0]).toMatchObject({ title: 'Paper', url: 'https://news.example.com/paper', publishedAt: null });
  });

  it('supports JSON Feed with external URLs, bounded content and invalid-date fallback', () => {
    const parsed = parseInformationFeed(`\uFEFF${JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: 'News', items: [
      { id: 'one', external_url: '/entry', title: '<b>Title</b>', content_html: `<script>malicious()</script><p>${'A'.repeat(700)}</p>`, date_published: 'invalid', attachments: [{ url: '/media/clip.mp4', mime_type: 'video/mp4' }] },
      { id: 'bad', url: 'http://10.1.2.3/internal', content_text: 'private' },
    ] })}`, base);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]).toMatchObject({ title: 'Title', publishedAt: null, mediaKind: 'video', mediaUrl: 'https://news.example.com/media/clip.mp4' });
    expect(parsed.entries[0].summary).toHaveLength(600);
    expect(parsed.entries[0].summary).not.toContain('malicious');
  });

  it('bounds projected entries and gives stable IDs across reordering', () => {
    const items = Array.from({ length: 205 }, (_, index) => ({ id: `${index}`, title: `Item ${index}`, url: `/item/${index}`, date_published: new Date(Date.UTC(2026, 0, index + 1)).toISOString() }));
    const parse = (entries: typeof items) => parseInformationFeed(JSON.stringify({ version: 'https://jsonfeed.org/version/1', items: entries }), base);
    const first = parse(items);
    expect(first.entries).toHaveLength(30);
    expect(first.entries[0].title).toBe('Item 199');
    expect(parse([items[199]]).entries[0].id).toBe(first.entries[0].id);
    expect(first.title).toBe('news.example.com');
  });

  it.each([
    '<!DOCTYPE rss [<!ENTITY secret SYSTEM "file:///etc/passwd">]><rss/>',
    '<!ENTITY x "expanded"><rss/>', '<rss><channel></rss>', '<html><body>not a feed</body></html>',
    '{"version":"1.1","items":[]}', '{"version":"https://jsonfeed.org/version/1.1"}', '{broken',
  ])('rejects unsafe or unsupported feed payloads', payload => {
    expect(() => parseInformationFeed(payload, base)).toThrow(BadRequestException);
  });

  it('enforces byte limits even for multi-byte text', () => {
    expect(() => parseInformationFeed('字'.repeat(Math.ceil(MAX_FEED_BYTES / 3)), base)).toThrow(/2 MB/);
  });

  it('discovers actual declared public feeds using HTML case-insensitive attributes', () => {
    const html = `<head>
      <!-- <link rel="alternate" type="application/rss+xml" href="https://wrong.example.com/comments"/> -->
      <script>const sample='<link rel="alternate" type="application/rss+xml" href="https://wrong.example.com/script"/>';</script>
      <link REL=ALTERNATE TYPE=application/rss+xml HREF="../rss?category=AI&amp;page=2">
    </head>`;
    expect(discoverInformationFeed(html, base)).toBe('https://news.example.com/rss?category=AI&page=2');
  });

  it('skips unsafe discovered sources and cannot execute, follow or embed HTML', () => {
    const html = `<link rel="alternate" type="application/rss+xml" href="http://localhost/feed"><link rel="alternate" type="application/rss+xml" href="/feed?api_key=private"><link rel="alternate" type="application/atom+xml" href="/atom">`;
    expect(discoverInformationFeed(html, base)).toBe('https://news.example.com/atom');
    expect(discoverInformationFeed('<iframe src="/feed"></iframe>', base)).toBeUndefined();
  });

  it('cleans control characters and script/style content without returning unbounded text', () => {
    expect(plainText('<script>secret</script><style>hidden</style><b>Hello</b>\u0000 &amp; world', 10)).toBe('Hello & wo');
  });
});
