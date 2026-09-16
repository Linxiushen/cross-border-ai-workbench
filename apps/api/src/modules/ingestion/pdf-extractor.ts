/**
 * 极简 PDF 文本抽取 —— 仅处理未压缩、未加密的 ascii PDF。
 *
 * 生产用 pdf-parse / pdfjs-dist；这里避免增依赖给个原理性的实现:
 *   1. PDF 是个 ASCII 结构 + 二进制 stream 的混合体
 *   2. 文本段在 BT...ET 块里，里面有 (text) Tj 或 [(part1) part2] TJ 操作符
 *   3. 抓所有 (...) Tj  和 [(...)] TJ 里的字符串，转义解码
 *   4. 对未压缩 stream 直接可读；压缩了 (Filter /FlateDecode) 这里跳过 → 用户该上传未压缩 PDF
 *
 * 限制:
 *   - 不解析 CMap / CID font → 中文/特殊字符可能错
 *   - 不处理 PDF/XFA forms
 *   - 不做 OCR (图片型 PDF 抓不到文字)
 *
 * 推荐用户上传文本型 PDF (Word 导出 / 标准印刷文档)。OCR 路径需要单独服务。
 */

export interface PdfExtractResult {
  text: string;
  pageCount: number;
  warnings: string[];
}

export function extractPdfText(buffer: Buffer): PdfExtractResult {
  const warnings: string[] = [];
  const raw = buffer.toString('latin1');
  if (!raw.startsWith('%PDF-')) {
    return { text: '', pageCount: 0, warnings: ['not a PDF file'] };
  }

  // 检测加密
  if (/\/Encrypt\s/.test(raw)) {
    warnings.push('PDF is encrypted; cannot extract');
    return { text: '', pageCount: 0, warnings };
  }

  // 估算 page count: /Type /Page (非 Pages)
  const pageMatches = raw.match(/\/Type\s*\/Page(?!s)/g);
  const pageCount = pageMatches?.length ?? 1;

  // 检测压缩 stream
  if (/Filter\s*\/FlateDecode/.test(raw)) {
    warnings.push('PDF uses FlateDecode compression; text may be partial. Re-save without compression for best results.');
  }

  // 抓 BT...ET 块里的文本
  const blocks = Array.from(raw.matchAll(/BT([\s\S]*?)ET/g));
  const lines: string[] = [];
  for (const block of blocks) {
    const content = block[1];
    // (text) Tj
    const tjMatches = Array.from(content.matchAll(/\(((?:\\\)|\\\(|[^()])*?)\)\s*Tj/g));
    for (const m of tjMatches) {
      const decoded = decodePdfString(m[1]);
      if (decoded.trim()) lines.push(decoded);
    }
    // [(parts)] TJ — 数组形式
    const tJMatches = Array.from(content.matchAll(/\[(.*?)\]\s*TJ/g));
    for (const m of tJMatches) {
      const parts = Array.from(m[1].matchAll(/\(((?:\\\)|\\\(|[^()])*?)\)/g));
      const joined = parts.map((p) => decodePdfString(p[1])).join('');
      if (joined.trim()) lines.push(joined);
    }
  }

  let text = lines.join('\n');
  // PDF 经常有连字符断行，简单 fold：行尾 - 后接小写字母 → 合并
  text = text.replace(/-\n([a-z])/g, '$1');
  text = text.replace(/\n{3,}/g, '\n\n');

  if (text.length < 50 && blocks.length > 0) {
    warnings.push('extracted very little text; PDF may be image-based (needs OCR)');
  }

  return { text, pageCount, warnings };
}

/** 解 PDF string 转义: \( \) \\ \n \r \t \f \b \\nnn */
function decodePdfString(s: string): string {
  return s
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\f/g, '\f')
    .replace(/\\b/g, '\b')
    .replace(/\\(\d{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
}
