import { describe, it, expect } from 'vitest';
import { isHighEntropy, isJwt, matchesValueShape } from '../../src/engine/valueShape';

/** A syntactically valid JWT (header.payload.signature, base64url). */
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';

describe('value shapes', () => {
  /** Validates JWT detection: three dot-separated base64url parts starting with the `eyJ` header marker. */
  it('isJwt accepts a JWT and rejects look-alikes', () => {
    expect(isJwt(JWT)).toBe(true);
    expect(isJwt('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.')).toBe(true);
    expect(isJwt('a.b.c')).toBe(false);
    expect(isJwt('eyJhbGci.only-two')).toBe(false);
    expect(isJwt('Microsoft.AspNetCore.Hosting')).toBe(false);
  });

  /** Validates the entropy heuristic: long base64/hex-looking tokens with digits match; words, paths, URLs and short values do not. */
  it('isHighEntropy flags random tokens and ignores ordinary values', () => {
    expect(isHighEntropy('9f86d081884c7d659a2feaa0c55ad015a3bf4f1b')).toBe(true);
    expect(isHighEntropy('k3J9xQ2mVb7LpR4tZw8Yc1Nd6HfGsA0u')).toBe(true);
    expect(isHighEntropy('Server=localhost')).toBe(false);
    expect(isHighEntropy('ThisIsAVeryLongIdentifierName')).toBe(false);
    expect(isHighEntropy('https://api.example.com/v1/users')).toBe(false);
    expect(isHighEntropy('abcdefghijklmnop123')).toBe(false);
    expect(isHighEntropy('')).toBe(false);
  });

  /** Validates that only the requested shapes are tested. */
  it('matchesValueShape honours the selected shapes', () => {
    expect(matchesValueShape(JWT, ['jwt'])).toBe(true);
    expect(matchesValueShape('9f86d081884c7d659a2feaa0c55ad015a3bf4f1b', ['jwt'])).toBe(false);
    expect(matchesValueShape(JWT, [])).toBe(false);
    expect(matchesValueShape(null, ['jwt', 'highEntropy'])).toBe(false);
  });

  /**
   * Validates that a token embedded in a larger value counts: a dotenv value such as `Bearer ${TOKEN}` expands
   * to a string that is no JWT itself, yet leaks one. Expected: embedded JWTs and random tokens match; ordinary
   * sentences and URLs without a token do not.
   */
  it('matchesValueShape finds a token inside a larger value', () => {
    expect(matchesValueShape(`Bearer ${JWT}`, ['jwt'])).toBe(true);
    expect(matchesValueShape(`Authorization: "Bearer ${JWT}"; x=1`, ['jwt'])).toBe(true);
    expect(matchesValueShape('token=9f86d081884c7d659a2feaa0c55ad015a3bf4f1b&x=1', ['highEntropy'])).toBe(true);
    expect(matchesValueShape('Bearer abc.def.ghi', ['jwt', 'highEntropy'])).toBe(false);
    expect(matchesValueShape('https://api.example.com/v1/users', ['jwt', 'highEntropy'])).toBe(false);
  });
});
