/**
 * Markdown (.md) exporter — trivial Blob + saveAs, no parsing.
 */

import { buildFilename } from './filename';

export async function exportMarkdown(text: string): Promise<void> {
  const { saveAs } = await import('file-saver');
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  saveAs(blob, buildFilename(text, 'md'));
}
