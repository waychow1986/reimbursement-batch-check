import { describe, expect, it } from 'vitest';
import { allowedMonths, currentMonth } from '../../src/uploads/months';

describe('核对月份范围（FR-017、D5）', () => {
  it('current month in Asia/Shanghai', () => {
    expect(currentMonth(new Date('2026-11-30T16:30:00Z'))).toBe('2026-12');
    expect(currentMonth(new Date('2026-12-02T02:00:00Z'))).toBe('2026-12');
  });
  it('24 months from current back', () => {
    const m = allowedMonths(new Date('2026-12-02T02:00:00Z'));
    expect(m).toHaveLength(24);
    expect(m[0]).toBe('2026-12');
    expect(m[1]).toBe('2026-11');
    expect(m[23]).toBe('2025-01');
  });
});
