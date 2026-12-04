// T-U1：短暂故障分类（编码计划 5.4；规格 FR-001、FR-006）。
import { describe, expect, it } from 'vitest';
import { isTransientDbError } from '../../src/worker/transient';

const withCode = (code: string, message = 'x') => Object.assign(new Error(message), { code });

describe('isTransientDbError', () => {
  it.each(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN'])(
    'node network error %s is transient', (code) => {
      expect(isTransientDbError(withCode(code))).toBe(true);
    });

  it.each(['08000', '08003', '08006', '08001', '08004', '57P01', '57P02', '57P03', '53300'])(
    'SQLSTATE %s is transient', (code) => {
      expect(isTransientDbError(withCode(code, 'terminating connection due to administrator command'))).toBe(true);
    });

  it.each([
    'Connection terminated',
    'Connection terminated unexpectedly',
    'timeout exceeded when trying to connect',
    'Query read timeout',
    'Client has encountered a connection error and is not queryable',
  ])('pg driver error "%s" is transient', (message) => {
    expect(isTransientDbError(new Error(message))).toBe(true);
  });

  it('AggregateError of connection refusals (node happy-eyeballs) is transient', () => {
    const e = new AggregateError([withCode('ECONNREFUSED'), withCode('ECONNREFUSED')], '');
    (e as unknown as { code: string }).code = 'ECONNREFUSED';
    expect(isTransientDbError(e)).toBe(true);
    expect(isTransientDbError(new AggregateError([withCode('ECONNREFUSED')], ''))).toBe(true);
  });

  it.each([
    ['TypeError', new TypeError('cannot read properties of undefined')],
    ['22P02 invalid text representation', withCode('22P02', 'invalid input syntax')],
    ['23505 unique violation', withCode('23505', 'duplicate key value')],
    ['exceljs error', new Error("End of data reached (data length = 0, required length = 4)")],
    ['plain object', { foo: 1 }],
    ['undefined', undefined],
    ['string', 'Connection terminated'],
  ])('%s is not transient', (_n, e) => {
    expect(isTransientDbError(e)).toBe(false);
  });
});
