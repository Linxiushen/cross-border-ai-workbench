/**
 * Word (.docx) exporter — dynamic import the `docx` lib + a tiny
 * line-walker markdown→AST so we don't pull in a full remark pipeline.
 *
 * Supported subset (matches what the Neptune research agent actually emits):
 *   - # / ## / ### / #### / ##### / ###### → HeadingLevel.HEADING_1..6
 *   - **bold**, *italic*, `code` inline runs
 *   - GFM-style tables `| a | b |\n|---|---|\n| 1 | 2 |`
 *   - Bullet (`-`, `*`, `+`) and ordered (`1.`) lists, flat (no nesting)
 *   - Blockquotes (`> ...`) rendered as italic paragraph with left indent
 *   - Fenced code blocks ```...``` rendered as monospace paragraph
 *   - Horizontal rules `---` rendered as a thematic break paragraph
 *   - Blank lines preserved as empty paragraphs
 *
 * Anything outside this subset is rendered as a plain paragraph with
 * inline formatting still applied. Good enough for sharable reports.
 */

import { buildFilename } from './filename';

interface InlineRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
}

/** Tokenise a line of markdown into bold/italic/code runs. Order matters: code → bold → italic. */
function parseInline(line: string): InlineRun[] {
  // Tokenise greedily. We walk the string and emit runs.
  const runs: InlineRun[] = [];
  let i = 0;
  while (i < line.length) {
    // inline code `xxx`
    if (line[i] === '`') {
      const end = line.indexOf('`', i + 1);
      if (end > i) {
        runs.push({ text: line.slice(i + 1, end), code: true });
        i = end + 1;
        continue;
      }
    }
    // bold **xxx**
    if (line[i] === '*' && line[i + 1] === '*') {
      const end = line.indexOf('**', i + 2);
      if (end > i + 1) {
        runs.push({ text: line.slice(i + 2, end), bold: true });
        i = end + 2;
        continue;
      }
    }
    // italic *xxx* (avoid colliding with bold — bold is checked above)
    if (line[i] === '*') {
      const end = line.indexOf('*', i + 1);
      if (end > i) {
        runs.push({ text: line.slice(i + 1, end), italic: true });
        i = end + 1;
        continue;
      }
    }
    // Plain run up to the next special char.
    const nextSpecial = line.slice(i).search(/[`*]/);
    if (nextSpecial < 0) {
      runs.push({ text: line.slice(i) });
      break;
    }
    if (nextSpecial === 0) {
      // Stand-alone special char that didn't pair — emit literally.
      runs.push({ text: line[i] });
      i++;
      continue;
    }
    runs.push({ text: line.slice(i, i + nextSpecial) });
    i += nextSpecial;
  }
  return runs;
}

/** Strip [text](url) links to just `text` before inline parsing. */
function stripLinks(line: string): string {
  return line.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1');
}

export async function exportDocx(text: string): Promise<void> {
  const [docxMod, fileSaverMod] = await Promise.all([
    import('docx'),
    import('file-saver'),
  ]);
  const {
    Document,
    Packer,
    Paragraph,
    TextRun,
    ImageRun,
    HeadingLevel,
    Table,
    TableRow,
    TableCell,
    WidthType,
    AlignmentType,
    BorderStyle,
  } = docxMod;
  const { saveAs } = fileSaverMod;

  const HEADING_BY_LEVEL = [
    HeadingLevel.HEADING_1,
    HeadingLevel.HEADING_2,
    HeadingLevel.HEADING_3,
    HeadingLevel.HEADING_4,
    HeadingLevel.HEADING_5,
    HeadingLevel.HEADING_6,
  ];

  const runsToTextRuns = (runs: InlineRun[]) =>
    runs
      .filter((r) => r.text.length > 0)
      .map(
        (r) =>
          new TextRun({
            text: r.text,
            bold: r.bold,
            italics: r.italic,
            font: r.code ? { name: 'Consolas' } : undefined,
          }),
      );

  // 拉取图片字节并内嵌进 docx（生成的图常以 ![](url) 出现）。资源带 CORS → fetch 可读。
  // 取不到则返回 null，调用处降级成占位文字，绝不让整篇导出失败。
  const fetchImageRun = async (url: string) => {
    try {
      const res = await fetch(url);
      if (!res.ok) return null;
      const blob = await res.blob();
      const buf = await blob.arrayBuffer();
      let w = 460;
      let h = 320;
      try {
        const bmp = await createImageBitmap(blob);
        const maxW = 460;
        const scale = bmp.width > maxW ? maxW / bmp.width : 1;
        w = Math.max(1, Math.round(bmp.width * scale));
        h = Math.max(1, Math.round(bmp.height * scale));
        bmp.close?.();
      } catch {
        /* 取不到尺寸就用默认值 */
      }
      const type = blob.type.includes('png')
        ? 'png'
        : blob.type.includes('gif')
          ? 'gif'
          : blob.type.includes('bmp')
            ? 'bmp'
            : 'jpg';
      return new ImageRun({ data: buf, type: type as any, transformation: { width: w, height: h } } as any);
    } catch {
      return null;
    }
  };

  const lines = text.replace(/\r\n/g, '\n').split('\n');
  // Paragraph and Table here are runtime values destructured from the dynamic
  // import; refer to them by `typeof` to type the array.
  const blocks: Array<InstanceType<typeof Paragraph> | InstanceType<typeof Table>> = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Empty line → spacer paragraph
    if (!line.trim()) {
      blocks.push(new Paragraph({ children: [new TextRun('')] }));
      i++;
      continue;
    }

    // Fenced code block
    if (/^```/.test(line)) {
      i++; // skip opening fence
      const codeLines: string[] = [];
      while (i < lines.length && !/^```/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // skip closing fence
      for (const c of codeLines) {
        blocks.push(
          new Paragraph({
            children: [new TextRun({ text: c || ' ', font: { name: 'Consolas' } })],
          }),
        );
      }
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push(
        new Paragraph({
          children: [new TextRun('')],
          border: { bottom: { color: '999999', space: 1, style: BorderStyle.SINGLE, size: 6 } },
        }),
      );
      i++;
      continue;
    }

    // Heading
    const hm = line.match(/^(#{1,6})\s+(.*)$/);
    if (hm) {
      const level = hm[1].length;
      const content = stripLinks(hm[2]);
      blocks.push(
        new Paragraph({
          heading: HEADING_BY_LEVEL[level - 1],
          children: runsToTextRuns(parseInline(content)),
        }),
      );
      i++;
      continue;
    }

    // Table — detect `| ... |` header followed by `|---|...|` separator
    if (/^\s*\|.+\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[-:\s|]+\|\s*$/.test(lines[i + 1])) {
      const tableLines: string[] = [line];
      i += 2; // skip header + separator
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        tableLines.push(lines[i]);
        i++;
      }
      const rows = tableLines.map((l) =>
        l
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split(/(?<!\\)\|/)
          .map((c) => c.replace(/\\\|/g, '|').trim()),
      );
      const tableRows = rows.map(
        (cells, rowIdx) =>
          new TableRow({
            children: cells.map(
              (cell) =>
                new TableCell({
                  width: { size: Math.floor(9000 / cells.length), type: WidthType.DXA },
                  children: [
                    new Paragraph({
                      children: runsToTextRuns(
                        // Force-bold header cells by flipping bold=true on every run.
                        parseInline(stripLinks(cell)).map((r) =>
                          rowIdx === 0 ? { ...r, bold: true } : r,
                        ),
                      ),
                    }),
                  ],
                }),
            ),
          }),
      );
      blocks.push(
        new Table({
          rows: tableRows,
          width: { size: 100, type: WidthType.PERCENTAGE },
        }),
      );
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const content = stripLinks(line.replace(/^\s*>\s?/, ''));
      blocks.push(
        new Paragraph({
          indent: { left: 360 },
          children: parseInline(content).map(
            (r) =>
              new TextRun({
                text: r.text,
                italics: true,
                bold: r.bold,
                color: '666666',
              }),
          ),
          alignment: AlignmentType.LEFT,
        }),
      );
      i++;
      continue;
    }

    // Unordered list
    const ulm = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (ulm) {
      const content = stripLinks(ulm[2]);
      blocks.push(
        new Paragraph({
          bullet: { level: 0 },
          children: runsToTextRuns(parseInline(content)),
        }),
      );
      i++;
      continue;
    }

    // Ordered list
    const olm = line.match(/^(\s*)\d+\.\s+(.*)$/);
    if (olm) {
      const content = stripLinks(olm[2]);
      blocks.push(
        new Paragraph({
          numbering: { reference: 'neptune-numbered', level: 0 },
          children: runsToTextRuns(parseInline(content)),
        }),
      );
      i++;
      continue;
    }

    // Standalone image: ![alt](url) on its own line → 内嵌图片（生成的商品图就是这样出现的）。
    const imgm = line.match(/^\s*!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/);
    if (imgm) {
      const run = await fetchImageRun(imgm[2]);
      blocks.push(
        new Paragraph({
          children: run
            ? [run]
            : [new TextRun({ text: `［图片］${imgm[1] || imgm[2]}`, italics: true, color: '888888' })],
        }),
      );
      i++;
      continue;
    }

    // Plain paragraph
    blocks.push(
      new Paragraph({
        children: runsToTextRuns(parseInline(stripLinks(line))),
      }),
    );
    i++;
  }

  const doc = new Document({
    numbering: {
      config: [
        {
          reference: 'neptune-numbered',
          levels: [
            {
              level: 0,
              format: 'decimal',
              text: '%1.',
              alignment: AlignmentType.START,
              style: { paragraph: { indent: { left: 360, hanging: 260 } } },
            },
          ],
        },
      ],
    },
    sections: [{ children: blocks }],
  });

  const blob = await Packer.toBlob(doc);
  saveAs(blob, buildFilename(text, 'docx'));
}
