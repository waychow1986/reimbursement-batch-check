import { describe, expect, it } from 'vitest';
import { generateTemporaryPassword, hashPassword, passwordRuleErrors, verifyPassword } from '../../src/auth/password';

describe('password hashing', () => {
  it('hashes with scrypt and verifies', async () => {
    const h = await hashPassword('abc12345');
    expect(h.startsWith('scrypt$16384$8$1$')).toBe(true);
    expect(h).not.toContain('abc12345');
    expect(await verifyPassword('abc12345', h)).toBe(true);
    expect(await verifyPassword('abc12346', h)).toBe(false);
  });
  it('same password hashes differently (salted)', async () => {
    expect(await hashPassword('abc12345')).not.toBe(await hashPassword('abc12345'));
  });
  it('rejects malformed hash', async () => {
    expect(await verifyPassword('x', 'garbage')).toBe(false);
  });
});

describe('password rules (FR-009)', () => {
  it('requires at least 8 chars', () => {
    expect(passwordRuleErrors('ab1')).toContain('PASSWORD_TOO_SHORT');
  });
  it('requires letter and digit', () => {
    expect(passwordRuleErrors('abcdefgh')).toContain('PASSWORD_NEEDS_LETTER_AND_DIGIT');
    expect(passwordRuleErrors('12345678')).toContain('PASSWORD_NEEDS_LETTER_AND_DIGIT');
  });
  it('accepts good password', () => {
    expect(passwordRuleErrors('abcd1234')).toEqual([]);
  });
});

describe('temporary password', () => {
  it('is 12 chars, no confusing chars, satisfies rules', () => {
    for (let i = 0; i < 200; i++) {
      const p = generateTemporaryPassword();
      expect(p).toHaveLength(12);
      expect(p).not.toMatch(/[0O1lI]/);
      expect(passwordRuleErrors(p)).toEqual([]);
    }
  });
});
