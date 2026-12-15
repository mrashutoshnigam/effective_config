/** Value shapes the user can opt into masking by (`effectiveConfig.maskValueShapes`). */
export type MaskShape = 'jwt' | 'highEntropy';

/** Every shape name, for validating settings. */
export const MASK_SHAPES: readonly MaskShape[] = ['jwt', 'highEntropy'];

/** Start of a JWT header: `{"` in base64url. */
const JWT_HEADER = 'eyJ';

/** Runs of base64url characters and dots, the candidates for a JWT inside a larger value. */
const DOTTED_RUN = /[A-Za-z0-9_.-]+/g;

/** Runs of token characters, the candidates for the entropy test inside a larger value. */
const TOKEN_RUN = /[A-Za-z0-9+/=_-]{20,}/g;

/** Runs of hex digits, tested apart from {@link TOKEN_RUN} so text glued to a hex token does not hide it. */
const HEX_RUN = /[0-9a-f]{20,}/gi;

/** A hex string with at least one letter, which tells it from a decimal number. */
const HEX = /^(?=.*[a-f])[0-9a-f]+$/i;

/** Characters of base64, base64url and hex tokens. */
const TOKEN_CHARS = /^[A-Za-z0-9+/=_-]+$/;

/** Fewest characters of a value the entropy heuristic considers. */
const MIN_ENTROPY_LENGTH = 20;

/** Fewest bits per character. Random base64 gives 4 to 6; long identifiers, GUIDs and paths can pass too. */
const MIN_ENTROPY_BITS = 3.5;

/** Fewest bits per character of a hex string: it has at most 4, and short random samples measure well below that. */
const MIN_HEX_ENTROPY_BITS = 3;

/**
 * Tests whether a value is or contains a JSON Web Token, signed or encrypted, whatever text it is glued to
 * (`Bearer%20eyJ...`, `tok-eyJ...`). Splits instead of matching one pattern so a hostile value costs linear time.
 * @param value The value.
 * @returns True when a part holding an `eyJ` header is followed by two more dot-separated parts.
 */
function containsJwt(value: string): boolean {
  return (value.match(DOTTED_RUN) ?? []).some((run) => run.split('.').slice(0, -2).some((part) => part.includes(JWT_HEADER)));
}

/**
 * Tests whether a value looks like a random secret token: 20+ characters of base64, base64url or hex,
 * containing a digit, with Shannon entropy of at least 3.5 bits per character (3 for hex). A heuristic: it can miss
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
  return bits >= (HEX.test(value) ? MIN_HEX_ENTROPY_BITS : MIN_ENTROPY_BITS);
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
  return (shapes.includes('jwt') && containsJwt(value))
    || (shapes.includes('highEntropy') && [...(value.match(TOKEN_RUN) ?? []), ...(value.match(HEX_RUN) ?? [])].some(isHighEntropy));
}
