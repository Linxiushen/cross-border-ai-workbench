import { describe, it, expect } from 'vitest';
import { extractReadable } from './html-readability';
import { extractPdfText } from './pdf-extractor';

describe('extractReadable — HTML 正文抽取', () => {
  it('抽 title + description', () => {
    const html = `<html><head><title>My Page</title><meta name="description" content="A great page"></head><body><p>Hello world this is content</p></body></html>`;
    const r = extractReadable(html);
    expect(r.title).toBe('My Page');
    expect(r.description).toBe('A great page');
  });

  it('去除 script/style/nav', () => {
    const html = `<body><script>alert(1)</script><style>.x{}</style><nav>menu links here</nav><p>real content paragraph that is long enough</p></body>`;
    const r = extractReadable(html);
    expect(r.text).not.toContain('alert');
    expect(r.text).not.toContain('.x{}');
    expect(r.text).toContain('real content');
  });

  it('优先抓 article 块', () => {
    const html = `<body><div>sidebar junk that is fairly long text</div><article><p>This is the main article body content paragraph</p></article></body>`;
    const r = extractReadable(html);
    expect(r.text).toContain('main article body');
  });

  it('解 HTML entities', () => {
    const html = `<body><p>Tom &amp; Jerry &lt;3 &quot;quotes&quot; and more text here padding</p></body>`;
    const r = extractReadable(html);
    expect(r.text).toContain('Tom & Jerry');
    expect(r.text).toContain('"quotes"');
  });

  it('数字实体解码', () => {
    const html = `<body><p>&#72;&#101;&#108;&#108;&#111; world extra padding for length req</p></body>`;
    const r = extractReadable(html);
    expect(r.text).toContain('Hello');
  });

  it('抓多个段落', () => {
    const html = `<body><h1>Title Header Here</h1><p>First paragraph with enough text</p><p>Second paragraph with enough text</p></body>`;
    const r = extractReadable(html);
    expect(r.text).toContain('First paragraph');
    expect(r.text).toContain('Second paragraph');
    expect(r.wordCount).toBeGreaterThan(5);
  });
});

describe('extractPdfText — PDF 文本抽取', () => {
  it('非 PDF 返回 warning', () => {
    const r = extractPdfText(Buffer.from('not a pdf'));
    expect(r.warnings).toContain('not a PDF file');
    expect(r.text).toBe('');
  });

  it('检测加密 PDF', () => {
    const r = extractPdfText(Buffer.from('%PDF-1.4\n/Encrypt 5 0 R\n'));
    expect(r.warnings.some((w) => w.includes('encrypted'))).toBe(true);
  });

  it('抽取 BT...ET 块里的 Tj 文本', () => {
    const pdf = `%PDF-1.4
1 0 obj
BT
(Hello PDF World) Tj
ET
endobj
/Type /Page
`;
    const r = extractPdfText(Buffer.from(pdf));
    expect(r.text).toContain('Hello PDF World');
  });

  it('抽取 TJ 数组文本', () => {
    const pdf = `%PDF-1.4
BT
[(Part one )(part two)] TJ
ET
/Type /Page
`;
    const r = extractPdfText(Buffer.from(pdf));
    expect(r.text).toContain('Part one');
    expect(r.text).toContain('part two');
  });

  it('FlateDecode 给出 warning', () => {
    const pdf = `%PDF-1.4
/Filter /FlateDecode
BT (visible text here that is long enough) Tj ET
/Type /Page
`;
    const r = extractPdfText(Buffer.from(pdf));
    expect(r.warnings.some((w) => w.includes('FlateDecode'))).toBe(true);
  });

  it('估算页数', () => {
    const pdf = `%PDF-1.4
/Type /Page
/Type /Page
/Type /Page
BT (text content goes here long enough) Tj ET
`;
    const r = extractPdfText(Buffer.from(pdf));
    expect(r.pageCount).toBe(3);
  });

  it('转义字符解码', () => {
    const pdf = `%PDF-1.4
BT (Tom \\(test\\) and more padding text) Tj ET
/Type /Page
`;
    const r = extractPdfText(Buffer.from(pdf));
    expect(r.text).toContain('Tom (test)');
  });
});
