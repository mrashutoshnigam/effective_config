/**
 * Spring `${name}` and `${name:default}` placeholder resolution, following the shape of
 * `PropertyPlaceholderHelper`: nested braces are counted, `:` separates a default, and `\${` is not
 * an escape. Configuration files are untrusted, so nesting depth, total expansions and output length
 * are bounded and cycles are detected.
 */

/** Deepest nesting of placeholders in names, defaults and looked-up values. */
export const MAX_PLACEHOLDER_DEPTH = 32;

/** Most placeholders evaluated for one value; stops exponential `${x}${x}` chains. */
export const MAX_PLACEHOLDER_EXPANSIONS = 1000;

/** Longest resolved text; bounds memory. */
export const MAX_PLACEHOLDER_LENGTH = 100_000;

/** Looks up a placeholder name; `key` is the display key of the property read, recorded as a reference. */
export interface PlaceholderLookup {
  (name: string): { value: string; key: string } | undefined;
}

/** Result of resolving one value. */
export interface PlaceholderResult {
  /** Resolved text; unresolvable placeholders are left as written. */
  value: string;
  /** Display keys read, in first-read order, deduplicated. */
  references: string[];
  /** Placeholder names that had no value and no default. */
  unresolved: string[];
  /** Set when resolution stopped: a property refers to itself, or a bound was hit. */
  error?: 'cycle' | 'limit';
}

/** State shared by every level of one resolution. */
interface State {
  /** The lookup. */
  lookup: PlaceholderLookup;
  /** Keys read. */
  references: string[];
  /** Names left unresolved. */
  unresolved: string[];
  /** Placeholders evaluated so far. */
  expansions: number;
  /** First error hit; once set every level stops. */
  error?: 'cycle' | 'limit';
}

/**
 * Adds a value to a list unless it is already there.
 * @param list List in first-seen order.
 * @param item Item to add.
 */
function addOnce(list: string[], item: string): void {
  if (!list.includes(item)) {
    list.push(item);
  }
}

/**
 * Finds the `}` closing a `${`, counting nested `{`.
 * @param text Text to scan.
 * @param from Offset just past the opening `${`.
 * @returns Offset of the closing brace, or -1 when it is unterminated.
 */
function closingBrace(text: string, from: number): number {
  let depth = 1;
  for (let i = from; i < text.length; i++) {
    if (text[i] === '{') {
      depth++;
    } else if (text[i] === '}' && --depth === 0) {
      return i;
    }
  }
  return -1;
}

/**
 * Finds the first `:` outside nested placeholders.
 * @param inner Text between `${` and its closing brace.
 * @returns Offset of the separator, or -1 when there is none.
 */
function defaultSeparator(inner: string): number {
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '{') {
      depth++;
    } else if (inner[i] === '}') {
      depth--;
    } else if (inner[i] === ':' && depth === 0) {
      return i;
    }
  }
  return -1;
}

/**
 * Resolves the placeholders of one text.
 * @param text Text to resolve.
 * @param state Shared state.
 * @param depth Nesting of this text; 0 at the top.
 * @param stack Keys whose values are being resolved, outermost first; a repeat is a cycle.
 * @returns The resolved text; cut short once an error is set.
 */
function resolve(text: string, state: State, depth: number, stack: readonly string[]): string {
  if (depth > MAX_PLACEHOLDER_DEPTH) {
    state.error ??= 'limit';
    return text;
  }
  let out = '';
  let i = 0;
  while (i < text.length && !state.error) {
    const start = text.indexOf('${', i);
    if (start < 0) {
      break;
    }
    const close = closingBrace(text, start + 2);
    if (close < 0) {
      break;
    }
    out += text.slice(i, start);
    i = close + 1;
    if (++state.expansions > MAX_PLACEHOLDER_EXPANSIONS) {
      state.error = 'limit';
      break;
    }
    const inner = text.slice(start + 2, close);
    const sep = defaultSeparator(inner);
    const name = resolve(sep < 0 ? inner : inner.slice(0, sep), state, depth + 1, stack);
    const hit = state.error ? undefined : state.lookup(name);
    if (state.error) {
      break;
    }
    if (hit) {
      if (stack.includes(hit.key)) {
        state.error = 'cycle';
        break;
      }
      addOnce(state.references, hit.key);
      out += resolve(hit.value, state, depth + 1, [...stack, hit.key]);
    } else if (sep >= 0) {
      out += resolve(inner.slice(sep + 1), state, depth + 1, stack);
    } else {
      addOnce(state.unresolved, name);
      out += text.slice(start, close + 1);
    }
    if (out.length > MAX_PLACEHOLDER_LENGTH) {
      state.error = 'limit';
    }
  }
  return out + text.slice(i);
}

/**
 * Resolves the placeholders in a property value. Work is bounded by {@link MAX_PLACEHOLDER_DEPTH},
 * {@link MAX_PLACEHOLDER_EXPANSIONS} and {@link MAX_PLACEHOLDER_LENGTH}; a property that refers back to
 * itself, directly or through others, ends with `error: 'cycle'`. Diagnostics built from the result
 * must not quote values.
 * @param value Value as written.
 * @param lookup Resolves a placeholder name to the raw value and display key of the property it names.
 * @returns The resolved text, the keys read, the unresolved names and the error, if any.
 */
export function resolvePlaceholders(value: string, lookup: PlaceholderLookup): PlaceholderResult {
  const state: State = { lookup, references: [], unresolved: [], expansions: 0 };
  let resolved = resolve(value, state, 0, []);
  if (resolved.length > MAX_PLACEHOLDER_LENGTH) {
    resolved = resolved.slice(0, MAX_PLACEHOLDER_LENGTH);
    state.error ??= 'limit';
  }
  const result: PlaceholderResult = { value: resolved, references: state.references, unresolved: state.unresolved };
  if (state.error) {
    result.error = state.error;
  }
  return result;
}
