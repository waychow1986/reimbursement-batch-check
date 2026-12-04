// T-U2：搜索词规范化（编码计划第 8 节；规格 FR-037～FR-040）。
import { describe, expect, it } from 'vitest';
import { HttpError } from '../../src/errors';
import { normalizeInvoice } from '../../src/check/values';
import { parseSearch } from '../../src/uploads/search';

describe('parseSearch', () => {
  it('trims leading/trailing whitespace incl. full-width and no-break spaces, keeps inner spaces', () => {
    expect(parseSearch('  销售 部  ')).toBe('销售 部');
    expect(parseSearch('　 报销　')).toBe('报销');
    expect(parseSearch('\tA B\n')).toBe('A B');
  });

  it('only whitespace / missing / non-string → null (no search)', () => {
    expect(parseSearch('')).toBeNull();
    expect(parseSearch('   　 ')).toBeNull();
    expect(parseSearch(undefined)).toBeNull();
    expect(parseSearch(['a', 'b'])).toBeNull();
  });

  it('100 characters accepted, 101 → 400 q TOO_LONG (counted as Unicode characters)', () => {
    expect(parseSearch('报'.repeat(100))).toBe('报'.repeat(100));
    expect(parseSearch('😀'.repeat(100))).toBe('😀'.repeat(100));
    let err: unknown;
    try { parseSearch('报'.repeat(101)); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ status: 400, code: 'VALIDATION_FAILED', details: { fields: { q: 'TOO_LONG' } } });
    expect(parseSearch(`  ${'报'.repeat(100)}  `)).toBe('报'.repeat(100));
  });

  it('special characters returned literally', () => {
    for (const s of ['%', '_', '\\', "'", '"', '100%_a', "O'Brien", 'a"b\\c']) expect(parseSearch(s)).toBe(s);
  });
});

describe('invoice search term uses the same normalization as duplicate checking', () => {
  it('removes all whitespace', () => {
    expect(normalizeInvoice('0448 12')).toBe('044812');
    expect(normalizeInvoice(' 04　48 12 ')).toBe('044812');
  });
});
