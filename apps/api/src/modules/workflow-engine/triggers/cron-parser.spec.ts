import { describe, it, expect } from 'vitest';
import {
  parseCron,
  nextCronTimeUTC,
  isValidCron,
  previewCron,
  describeCron,
  CronParseError,
} from './cron-parser.util';

describe('parseCron', () => {
  it('parses 5-field basic expression', () => {
    const p = parseCron('0 0 * * *');
    expect(p.minutes.has(0)).toBe(true);
    expect(p.hours.has(0)).toBe(true);
    expect(p.domStar).toBe(true);
    expect(p.dowStar).toBe(true);
    expect(p.months.size).toBe(12);
  });

  it('expands */15 to 0,15,30,45', () => {
    const p = parseCron('*/15 * * * *');
    expect([...p.minutes].sort((a, b) => a - b)).toEqual([0, 15, 30, 45]);
  });

  it('expands 1,5,10', () => {
    const p = parseCron('1,5,10 * * * *');
    expect([...p.minutes].sort((a, b) => a - b)).toEqual([1, 5, 10]);
  });

  it('expands range 1-5', () => {
    const p = parseCron('1-5 * * * *');
    expect([...p.minutes].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
  });

  it('expands range/step 0-30/10', () => {
    const p = parseCron('0-30/10 * * * *');
    expect([...p.minutes].sort((a, b) => a - b)).toEqual([0, 10, 20, 30]);
  });

  it('accepts MON-FRI alias', () => {
    const p = parseCron('0 9 * * MON-FRI');
    expect([...p.daysOfWeek].sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('accepts JAN alias for month', () => {
    const p = parseCron('0 0 1 JAN *');
    expect([...p.months]).toEqual([1]);
  });

  it('expands @daily to midnight', () => {
    const p = parseCron('@daily');
    expect(p.minutes.has(0)).toBe(true);
    expect(p.hours.has(0)).toBe(true);
    expect(p.minutes.size).toBe(1);
    expect(p.hours.size).toBe(1);
  });

  it('expands @hourly to top of hour', () => {
    const p = parseCron('@hourly');
    expect(p.minutes.size).toBe(1);
    expect(p.minutes.has(0)).toBe(true);
    expect(p.hours.size).toBe(24);
  });

  it('normalizes dow 7 to 0 (sunday)', () => {
    const p = parseCron('0 0 * * 7');
    expect(p.daysOfWeek.has(0)).toBe(true);
  });

  it('rejects wrong field count', () => {
    expect(() => parseCron('0 0 *')).toThrow(CronParseError);
  });

  it('rejects out-of-range values', () => {
    expect(() => parseCron('99 * * * *')).toThrow(CronParseError);
  });

  it('rejects bad step', () => {
    expect(() => parseCron('*/0 * * * *')).toThrow(CronParseError);
  });
});

describe('nextCronTimeUTC', () => {
  it('@daily next fire at next UTC midnight', () => {
    const from = new Date('2026-05-31T12:34:56.000Z');
    const next = nextCronTimeUTC('@daily', from)!;
    expect(next.toISOString()).toBe('2026-06-01T00:00:00.000Z');
  });

  it('@hourly next fire at next UTC hour boundary', () => {
    const from = new Date('2026-05-31T12:34:56.000Z');
    const next = nextCronTimeUTC('@hourly', from)!;
    expect(next.toISOString()).toBe('2026-05-31T13:00:00.000Z');
  });

  it('"30 14 * * *" picks today 14:30 if not yet past, else tomorrow', () => {
    const from = new Date('2026-05-31T10:00:00.000Z');
    const next = nextCronTimeUTC('30 14 * * *', from)!;
    expect(next.toISOString()).toBe('2026-05-31T14:30:00.000Z');

    const from2 = new Date('2026-05-31T20:00:00.000Z');
    const next2 = nextCronTimeUTC('30 14 * * *', from2)!;
    expect(next2.toISOString()).toBe('2026-06-01T14:30:00.000Z');
  });

  it('"*/15 * * * *" rounds up to next quarter-hour', () => {
    const from = new Date('2026-05-31T10:07:00.000Z');
    const next = nextCronTimeUTC('*/15 * * * *', from)!;
    expect(next.toISOString()).toBe('2026-05-31T10:15:00.000Z');
  });

  it('"0 0 1 * *" jumps to first of next month', () => {
    const from = new Date('2026-05-15T10:00:00.000Z');
    const next = nextCronTimeUTC('0 0 1 * *', from)!;
    expect(next.toISOString()).toBe('2026-06-01T00:00:00.000Z');
  });

  it('"0 9 * * MON-FRI" picks next weekday 09:00', () => {
    // 2026-05-30 is a Saturday → next firing is Monday 06-01 09:00
    const from = new Date('2026-05-30T20:00:00.000Z');
    const next = nextCronTimeUTC('0 9 * * MON-FRI', from)!;
    expect(next.getUTCDay()).toBe(1); // Monday
    expect(next.getUTCHours()).toBe(9);
    expect(next.getUTCMinutes()).toBe(0);
  });

  it('rejects garbage cron when validating', () => {
    expect(isValidCron('not a cron')).toBe(false);
    expect(isValidCron('@daily')).toBe(true);
    expect(isValidCron('0 0 * * *')).toBe(true);
  });

  it('previewCron returns N strictly increasing fires', () => {
    const fires = previewCron('@hourly', 4, new Date('2026-05-31T00:00:00.000Z'));
    expect(fires.length).toBe(4);
    for (let i = 1; i < fires.length; i++) {
      expect(fires[i].getTime()).toBeGreaterThan(fires[i - 1].getTime());
    }
  });

  it('describeCron renders friendly labels', () => {
    expect(describeCron('@daily')).toMatch(/Daily at 00:00 UTC/);
    expect(describeCron('@hourly')).toMatch(/Hourly at :00/);
    expect(describeCron('0 9 * * MON-FRI')).toMatch(/Mon, Tue, Wed, Thu, Fri/);
    // fallback shows the raw expr
    expect(describeCron('0 0 1 1 *')).toMatch(/Cron|UTC/);
  });
});
