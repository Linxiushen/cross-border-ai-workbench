/**
 * Production cron parser — pure TS, no external deps.
 *
 * Supports the standard 5-field cron syntax used by Vixie cron / unix crontab:
 *
 *   ┌─────── minute        (0-59)
 *   │ ┌───── hour          (0-23)
 *   │ │ ┌─── day of month  (1-31)
 *   │ │ │ ┌─ month         (1-12, JAN-DEC)
 *   │ │ │ │ ┌ day of week   (0-7, 0&7=Sun, SUN-SAT)
 *   * * * * *
 *
 * Fields accept:
 *   - `*`              → every value in range
 *   - `N`              → exact value
 *   - `N-M`            → inclusive range
 *   - `N-M/S` or `*​/S` → step S over a range (default range = full)
 *   - `A,B,C`          → list (each item may itself be a range/step)
 *
 * Special strings: @yearly @annually @monthly @weekly @daily @hourly
 *
 * Day-of-month + day-of-week semantics match POSIX:
 *   - If BOTH are restricted (not *), the cron fires on days matching EITHER
 *     (this is what crontab actually does — surprising but standard).
 *
 * The parser also exports `describeCron(expr)` to render a short English label
 * for the trigger editor in the builder.
 *
 * We deliberately avoid pulling in `cron-parser` (4.9MB w/ deps, brittle on
 * pnpm hoisting) — this implementation is ~250 LoC and unit-tested.
 */

export interface CronExpr {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  /** true if the field used `*` (drives the DOM/DOW union vs intersection rule) */
  domStar: boolean;
  dowStar: boolean;
}

const MONTH_ALIAS: Record<string, number> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};

const DOW_ALIAS: Record<string, number> = {
  SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6,
};

const SPECIALS: Record<string, string> = {
  '@yearly':   '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly':  '0 0 1 * *',
  '@weekly':   '0 0 * * 0',
  '@daily':    '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly':   '0 * * * *',
};

export class CronParseError extends Error {
  constructor(public readonly expr: string, msg: string) {
    super(`invalid cron expression "${expr}": ${msg}`);
    this.name = 'CronParseError';
  }
}

/** Parse a 5-field cron expression (or @-special) into normalized sets. Throws CronParseError. */
export function parseCron(rawExpr: string): CronExpr {
  if (!rawExpr || typeof rawExpr !== 'string') {
    throw new CronParseError(String(rawExpr), 'empty');
  }
  let expr = rawExpr.trim();
  if (SPECIALS[expr.toLowerCase()]) expr = SPECIALS[expr.toLowerCase()];

  const parts = expr.split(/\s+/);
  if (parts.length !== 5) {
    throw new CronParseError(rawExpr, `expected 5 fields, got ${parts.length}`);
  }
  const [minF, hourF, domF, monF, dowF] = parts;

  const expand = (field: string, min: number, max: number, alias?: Record<string, number>): Set<number> => {
    const out = new Set<number>();
    for (const piece of field.split(',')) {
      let p = piece.trim();
      if (!p) throw new CronParseError(rawExpr, `empty list item in "${field}"`);

      // step
      let step = 1;
      const slash = p.indexOf('/');
      if (slash >= 0) {
        const s = Number(p.slice(slash + 1));
        if (!Number.isInteger(s) || s < 1) throw new CronParseError(rawExpr, `bad step "${p}"`);
        step = s;
        p = p.slice(0, slash);
        if (p === '' || p === '*') p = `${min}-${max}`;
      }

      let lo: number, hi: number;
      if (p === '*') { lo = min; hi = max; }
      else if (p.includes('-')) {
        const [a, b] = p.split('-');
        lo = resolveAtom(a, alias);
        hi = resolveAtom(b, alias);
      } else {
        lo = hi = resolveAtom(p, alias);
      }

      if (!Number.isInteger(lo) || !Number.isInteger(hi)) {
        throw new CronParseError(rawExpr, `bad atom in "${piece}"`);
      }
      if (lo > hi) throw new CronParseError(rawExpr, `range ${lo}-${hi} reversed`);
      if (lo < min || hi > max) {
        // tolerate dow=7 → 0
        if (alias === DOW_ALIAS && hi === 7) hi = 6;
        else throw new CronParseError(rawExpr, `value out of range ${lo}-${hi} (allowed ${min}-${max})`);
      }
      for (let v = lo; v <= hi; v += step) out.add(v);
    }
    return out;
  };

  const minutes     = expand(minF, 0, 59);
  const hours       = expand(hourF, 0, 23);
  const daysOfMonth = expand(domF, 1, 31);
  const months      = expand(monF, 1, 12, MONTH_ALIAS);
  const dowRaw      = expand(dowF, 0, 7, DOW_ALIAS);
  // normalize Sunday (7 → 0)
  const daysOfWeek = new Set<number>();
  for (const d of dowRaw) daysOfWeek.add(d === 7 ? 0 : d);

  return {
    minutes, hours, daysOfMonth, months, daysOfWeek,
    domStar: domF.trim() === '*',
    dowStar: dowF.trim() === '*',
  };
}

function resolveAtom(token: string, alias?: Record<string, number>): number {
  const t = token.trim().toUpperCase();
  if (alias && t in alias) return alias[t];
  const n = Number(t);
  if (!Number.isInteger(n)) return NaN;
  return n;
}

/**
 * Compute the next time (strictly after `from`) when a cron expression fires, in UTC.
 *
 * Returns `null` if no match is found within `lookaheadDays` (default 366).
 * The search is O(minutes), iterating minute-by-minute from `from+1min` with
 * smart field skipping (jump to next valid month / day when current is invalid).
 */
export function nextCronTimeUTC(expr: string, from: Date = new Date(), lookaheadDays = 366): Date | null {
  const parsed = parseCron(expr);
  // round up to next minute boundary
  const start = new Date(from.getTime());
  start.setUTCSeconds(0, 0);
  start.setUTCMinutes(start.getUTCMinutes() + 1);

  const limit = new Date(from.getTime() + lookaheadDays * 86400_000);
  const t = new Date(start.getTime());

  while (t.getTime() <= limit.getTime()) {
    const M = t.getUTCMonth() + 1;
    if (!parsed.months.has(M)) {
      // jump to next month
      t.setUTCDate(1);
      t.setUTCHours(0, 0, 0, 0);
      t.setUTCMonth(t.getUTCMonth() + 1);
      continue;
    }
    const dom = t.getUTCDate();
    const dow = t.getUTCDay(); // 0=Sun..6=Sat
    if (!dayMatches(parsed, dom, dow)) {
      // jump to next day
      t.setUTCHours(0, 0, 0, 0);
      t.setUTCDate(t.getUTCDate() + 1);
      continue;
    }
    if (!parsed.hours.has(t.getUTCHours())) {
      t.setUTCMinutes(0, 0, 0);
      t.setUTCHours(t.getUTCHours() + 1);
      continue;
    }
    if (!parsed.minutes.has(t.getUTCMinutes())) {
      t.setUTCSeconds(0, 0);
      t.setUTCMinutes(t.getUTCMinutes() + 1);
      continue;
    }
    return new Date(t.getTime());
  }
  return null;
}

/**
 * POSIX cron DOM/DOW rule: if both fields are restricted (not `*`), match either.
 * If only one is restricted, only that one constrains the firing day.
 */
function dayMatches(p: CronExpr, dom: number, dow: number): boolean {
  if (!p.domStar && !p.dowStar) {
    return p.daysOfMonth.has(dom) || p.daysOfWeek.has(dow);
  }
  if (!p.domStar) return p.daysOfMonth.has(dom);
  if (!p.dowStar) return p.daysOfWeek.has(dow);
  return true; // both `*` → any day
}

/** Quick boolean check whether `expr` is parseable. */
export function isValidCron(expr: string): boolean {
  try { parseCron(expr); return true; } catch { return false; }
}

/**
 * Compute the next N firing times. Useful for the trigger preview UI
 * ("this cron will next fire at: ...").
 */
export function previewCron(expr: string, count = 5, from: Date = new Date()): Date[] {
  const out: Date[] = [];
  let cursor = from;
  for (let i = 0; i < count; i++) {
    const next = nextCronTimeUTC(expr, cursor);
    if (!next) break;
    out.push(next);
    cursor = next;
  }
  return out;
}

/** Render a short English description of a cron expression (best-effort, no i18n). */
export function describeCron(expr: string): string {
  try {
    const p = parseCron(expr);
    const everyMin = p.minutes.size === 60;
    const everyHour = p.hours.size === 24;
    const everyDom = p.domStar;
    const everyDow = p.dowStar;
    const everyMonth = p.months.size === 12;

    if (everyMin && everyHour && everyDom && everyDow && everyMonth) return 'Every minute';
    if (everyHour && everyDom && everyDow && everyMonth && p.minutes.size === 1) {
      return `Hourly at :${pad2([...p.minutes][0])}`;
    }
    if (everyDom && everyDow && everyMonth && p.minutes.size === 1 && p.hours.size === 1) {
      return `Daily at ${pad2([...p.hours][0])}:${pad2([...p.minutes][0])} UTC`;
    }
    if (everyDom && everyMonth && p.minutes.size === 1 && p.hours.size === 1 && p.daysOfWeek.size <= 7) {
      const dows = [...p.daysOfWeek].sort().map((d) => DOW_NAMES[d]).join(', ');
      return `${dows} at ${pad2([...p.hours][0])}:${pad2([...p.minutes][0])} UTC`;
    }
    return `Cron: ${expr}`;
  } catch {
    return `Cron: ${expr}`;
  }
}

const DOW_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function pad2(n: number): string { return n.toString().padStart(2, '0'); }
