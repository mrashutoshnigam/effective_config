import { describe, it, expect } from 'vitest';
import { isHighEntropy, matchesValueShape } from '../../src/engine/valueShape';

/** A syntactically valid JWT (header.payload.signature, base64url). */
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';

describe('value shapes', () => {
  /** Validates JWT detection: three dot-separated base64url parts, the first holding the `eyJ` header marker. */
  it('jwt accepts a JWT and rejects look-alikes', () => {
    const jwt = (value: string): boolean => matchesValueShape(value, ['jwt']);
    expect(jwt(JWT)).toBe(true);
    expect(jwt('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.')).toBe(true);
    expect(jwt('a.b.c')).toBe(false);
    expect(jwt('eyJhbGci.only-two')).toBe(false);
    expect(jwt('Microsoft.AspNetCore.Hosting')).toBe(false);
  });

  /**
   * Validates that text glued to a JWT does not hide it: `OTEL_EXPORTER_OTLP_HEADERS` encodes the space as `%20`,
   * and prefixes such as `tok-` are common. Expected: every form matches, as does an encrypted token (JWE) whose
   * key part is empty.
   */
  it.each([`Authorization=Bearer%20${JWT}`, `tok-${JWT}`, `token_${JWT}`, `v1.${JWT}`, `x${JWT}`, 'eyJhbGciOiJkaXIifQ..aXY.Y3Q.dGFn'])('jwt finds a glued or encrypted token — %s', (value) => {
    expect(matchesValueShape(value, ['jwt'])).toBe(true);
  });

  /** Validates that a long hostile value is tested in linear time: 1 MB of repeated header markers ends quickly, unmatched. */
  it('jwt stays fast on a long value', () => {
    const started = Date.now();
    expect(matchesValueShape('-eyJ'.repeat(250_000), ['jwt', 'highEntropy'])).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  /**
   * Validates short hex secrets: 16 symbols cap hex at 4 bits, and a 32-character sample often measures below the
   * general 3.5. Expected: a 32-hex key at about 3.36 bits matches alone and inside a value; a decimal number does not.
   */
  it('highEntropy flags a 32-character hex key but not a long number', () => {
    const hex = '28d61f7b1f07d88c18f1068410d140b5';
    expect(isHighEntropy(hex)).toBe(true);
    expect(matchesValueShape(`https://h/?id=${hex}`, ['highEntropy'])).toBe(true);
    expect(isHighEntropy('31415926535897932384626433')).toBe(false);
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
