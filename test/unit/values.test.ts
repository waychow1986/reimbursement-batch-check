import { describe, expect, it } from 'vitest';
import { cellText, formatAmount, isBlank, normalizeInvoice, parseAmount, parseDate } from '../../src/check/values';

describe('cellText', () => {
  it('handles exceljs value kinds', () => {
    expect(cellText(null)).toBe('');
    expect(cellText(undefined)).toBe('');
    expect(cellText('abc')).toBe('abc');
    expect(cellText(1280.5)).toBe('1280.5');
    expect(cellText(new Date(Date.UTC(2026, 10, 3)))).toBe('2026-11-03');
    expect(cellText({ formula: 'A1+1', result: 42 })).toBe('42');
    expect(cellText({ formula: 'A1', result: new Date(Date.UTC(2026, 0, 2)) })).toBe('2026-01-02');
    expect(cellText({ richText: [{ text: '销售' }, { text: '一部' }] })).toBe('销售一部');
    expect(cellText({ text: '链接', hyperlink: 'http://x' })).toBe('链接');
    expect(cellText({ error: '#N/A' })).toBe('#N/A');
    expect(cellText(true)).toBe('TRUE');
    expect(cellText({ sharedFormula: 'A1', result: 'x' })).toBe('x');
  });
});

describe('isBlank', () => {
  it('treats spaces incl. full-width as blank', () => {
    expect(isBlank('')).toBe(true);
    expect(isBlank('   ')).toBe(true);
    expect(isBlank('　 \t')).toBe(true);
    expect(isBlank(' a ')).toBe(false);
  });
});

describe('normalizeInvoice (FR-035)', () => {
  it('removes all whitespace', () => {
    expect(normalizeInvoice('04412300 1188201')).toBe('044123001188201');
    expect(normalizeInvoice(' 0441　2300\t1188201 ')).toBe('044123001188201');
  });
});

describe('parseAmount (A-3)', () => {
  it('numbers', () => {
    expect(parseAmount(1280)).toEqual({ ok: true, micros: 1280000000n });
    expect(parseAmount(0.1)).toEqual({ ok: true, micros: 100000n });
    expect(parseAmount(0)).toEqual({ ok: false });
    expect(parseAmount(-5)).toEqual({ ok: false });
  });
  it('text', () => {
    expect(parseAmount(' 3600.00 ')).toEqual({ ok: true, micros: 3600000000n });
    expect(parseAmount('1,280.50')).toEqual({ ok: true, micros: 1280500000n });
    expect(parseAmount('12,34')).toEqual({ ok: false });
    expect(parseAmount('约120')).toEqual({ ok: false });
    expect(parseAmount('abc')).toEqual({ ok: false });
    expect(parseAmount('0.00')).toEqual({ ok: false });
    expect(parseAmount('-1')).toEqual({ ok: false });
  });
  it('formula result', () => {
    expect(parseAmount({ formula: 'B1*2', result: 50 })).toEqual({ ok: true, micros: 50000000n });
  });
  it('dates/booleans are not amounts', () => {
    expect(parseAmount(new Date())).toEqual({ ok: false });
    expect(parseAmount(true)).toEqual({ ok: false });
  });
});

describe('formatAmount', () => {
  it('two decimals minimum with thousands', () => {
    expect(formatAmount(3600000000n)).toEqual({ plain: '3600.00', display: '3,600.00' });
    expect(formatAmount(1234567n)).toEqual({ plain: '1.234567', display: '1.234567' });
    expect(formatAmount(1500000n)).toEqual({ plain: '1.50', display: '1.50' });
  });
});

describe('parseDate (A-4)', () => {
  it('excel dates', () => {
    expect(parseDate(new Date(Date.UTC(2026, 10, 3)))).toEqual({ ok: true, iso: '2026-11-03' });
  });
  it('text formats', () => {
    expect(parseDate('2026-11-03')).toEqual({ ok: true, iso: '2026-11-03' });
    expect(parseDate('2026/11/3')).toEqual({ ok: true, iso: '2026-11-03' });
    expect(parseDate('2026.1.9')).toEqual({ ok: true, iso: '2026-01-09' });
    expect(parseDate('2026年11月3日')).toEqual({ ok: true, iso: '2026-11-03' });
    expect(parseDate(' 2026-11-03 ')).toEqual({ ok: true, iso: '2026-11-03' });
  });
  it('invalid', () => {
    expect(parseDate('11月31日')).toEqual({ ok: false });
    expect(parseDate('2026-11-31')).toEqual({ ok: false });
    expect(parseDate('2026-02-29')).toEqual({ ok: false });
    expect(parseDate('2026/11-03')).toEqual({ ok: false });
    expect(parseDate(46329)).toEqual({ ok: false });
    expect(parseDate('昨天')).toEqual({ ok: false });
  });
  it('leap day ok', () => {
    expect(parseDate('2028-02-29')).toEqual({ ok: true, iso: '2028-02-29' });
  });
});
