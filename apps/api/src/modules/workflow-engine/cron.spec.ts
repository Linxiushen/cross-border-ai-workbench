import { describe, it, expect } from 'vitest';
import { computeNextCronTime } from './workflow.service';

describe('computeNextCronTime', () => {
  it('无表达式默认下个整点', () => {
    const next = computeNextCronTime(undefined);
    expect(next.getUTCMinutes()).toBe(0);
    expect(next.getTime()).toBeGreaterThan(Date.now());
  });

  it('"M H * * *" 形式算出当天/次日该时刻', () => {
    const next = computeNextCronTime('30 14 * * *');
    expect(next.getUTCMinutes()).toBe(30);
    expect(next.getUTCHours()).toBe(14);
    expect(next.getTime()).toBeGreaterThan(Date.now());
  });

  it('过去的时刻顺延到次日', () => {
    // 取一个肯定已过的时刻：0 0（午夜），若现在已过则应是明天
    const next = computeNextCronTime('0 0 * * *');
    expect(next.getTime()).toBeGreaterThan(Date.now());
    expect(next.getUTCHours()).toBe(0);
    expect(next.getUTCMinutes()).toBe(0);
  });

  it('含 */ 通配退化为下个整点', () => {
    const next = computeNextCronTime('*/15 * * * *');
    expect(next.getUTCMinutes()).toBe(0);
  });

  it('含逗号列表退化为下个整点', () => {
    const next = computeNextCronTime('0,30 * * * *');
    expect(next.getUTCMinutes()).toBe(0);
  });
});
