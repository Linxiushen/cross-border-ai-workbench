/**
 * Filename helpers for report exports.
 *
 * Convention: `report-YYYY-MM-DD-<slug>.<ext>`
 *   - <slug> is derived from the first markdown heading in the report
 *     (lowercased, non-alphanumeric → '-', max 40 chars, trimmed of dashes).
 *   - Falls back to 'report' when no heading is present.
 */

/** Extract a URL-safe slug from the first markdown heading in `text`. */
export function slugFromText(text: string, maxLen = 40): string {
  const headingMatch = text.match(/^#+\s+(.+)$/m);
  const raw = headingMatch?.[1]?.trim() ?? '';
  if (!raw) return 'report';
  // Allow CJK + alnum, replace everything else with '-'. We use \p{L}\p{N}
  // to keep Chinese / Japanese / Korean / emoji-adjacent letters readable
  // in the filename, then trim and cap length.
  const slug = raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen)
    .replace(/-+$/g, '');
  return slug || 'report';
}

/** Today's date as `YYYY-MM-DD` in local time. */
export function todayStamp(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Build a full filename: `report-YYYY-MM-DD-<slug>.<ext>`. */
export function buildFilename(text: string, ext: string): string {
  const slug = slugFromText(text);
  return `report-${todayStamp()}-${slug}.${ext}`;
}
