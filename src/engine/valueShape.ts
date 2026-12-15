/** Value shapes the user can opt into masking by (`effectiveConfig.maskValueShapes`). */
export type MaskShape = 'jwt' | 'highEntropy';

/** Every shape name, for validating settings. */
export const MASK_SHAPES: readonly MaskShape[] = ['jwt', 'highEntropy'];

/** Three base64url parts, the first being a JWT header (`{"` encodes to `eyJ`); the signature may be empty. */
const JWT = /^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;

/** A JWT inside a larger value, not glued to other token characters. */
const EMBEDDED_JWT = /(?<![A-Za-z0-9_.-])eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/;

/** Runs of token characters, the candidates for the entropy test inside a larger value. */
const TOKEN_RUN = /[A-Za-z0-9+/=_-]{20,}/g;

/** Characters of base64, base64url and hex tokens. */
const TOKEN_CHARS = /^[A-Za-z0-9+/=_-]+$/;

/** Fewest characters of a value the entropy heuristic considers. */
const MIN_ENTROPY_LENGTH = 20;

/** Fewest bits per character: random hex gives about 3.7, random base64 about 5; identifiers stay below. */
const MIN_ENTROPY_BITS = 3.5;

/**
 * Tests whether a value looks like a JSON Web Token.
 * @param value The value.
 * @returns True for `header.payload.signature` in base64url with an `eyJ` header.
 */
export function isJwt(value: string): boolean {
  return JWT.test(value);
}

/**
 * Tests whether a value looks like a random secret token: 20+ characters of base64, base64url or hex,
 * containing a digit, with Shannon entropy of at least 3.5 bits per character. A heuristic: it can miss
 * short secrets and flag long random-looking identifiers, which is why it is opt-in.
 * @param value The value.
 * @returns True when the value looks like a random token.
 */
export function isHighEntropy(value: string): boolean {
  if (value.length < MIN_ENTROPY_LENGTH || !TOKEN_CHARS.test(value) || !/\d/.test(value)) {
    return false;
  }
  const counts = new Map<string, number>();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / value.length;
    bits -= p * Math.log2(p);
  }
  return bits >= MIN_ENTROPY_BITS;
}

/**
 * Tests a value against the enabled shapes, also looking inside it: a value expanded from a reference, such
 * as `Bearer ${TOKEN}`, is no token itself but contains one.
 * @param value The value; null (a deletion) never matches.
 * @param shapes Enabled shapes.
 * @returns True when the value, or a token inside it, matches an enabled shape.
 */
export function matchesValueShape(value: string | null, shapes: readonly MaskShape[]): boolean {
  if (value === null) {
    return false;
  }
  return (shapes.includes('jwt') && EMBEDDED_JWT.test(value))
    || (shapes.includes('highEntropy') && (isHighEntropy(value) || (value.match(TOKEN_RUN) ?? []).some(isHighEntropy)));
}
