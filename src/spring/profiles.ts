import type { Diagnostic } from '../engine/types';

/** Upper bound on the number of profiles in an expanded active list. */
const MAX_PROFILES = 1000;

/**
 * Splits a comma separated profile list: trims, drops empties, de-duplicates keeping the first occurrence.
 * @param text Raw list text, e.g. ` dev, ,dev ,local`.
 * @returns The profile names in first-seen order.
 */
export function parseProfileList(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(',')) {
    const name = part.trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** Characters and sequences that would let a profile name act as a path: separators, `..`, NUL and a drive colon. */
const UNSAFE_PROFILE_NAME = /[/\\\0:]|\.\./;

/**
 * Tells whether a profile name is safe to interpolate into `application-{name}.ext` file names.
 * @param name Profile name.
 * @returns False for names containing `/`, `\`, `..`, NUL or `:`.
 */
export function isValidProfileName(name: string): boolean {
  return !UNSAFE_PROFILE_NAME.test(name);
}

/** Parsed profile expression: evaluates against the set of active profiles. */
type ProfileNode = (active: ReadonlySet<string>) => boolean;

/** Thrown internally for malformed expressions; never escapes `matchesProfiles`. */
class MalformedExpression extends Error {}

/**
 * Asserts a parse condition, as ProfilesParser.assertWellFormed.
 * @param ok Condition that must hold.
 */
function wellFormed(ok: boolean): void {
  if (!ok) throw new MalformedExpression();
}

/**
 * Parses one expression following org.springframework.core.env.ProfilesParser: tokens `( ) & | !`,
 * `!` binds to the next operand, `&` and `|` cannot be mixed at one level without parentheses.
 * @param expression A single expression without top-level commas.
 * @returns The evaluable node.
 * @throws MalformedExpression when the expression is not well formed.
 */
function parseExpression(expression: string): ProfileNode {
  wellFormed(expression.trim().length > 0);
  const tokens = (expression.match(/[()&|!]|[^()&|!]+/g) ?? []).map((t) => t.trim()).filter((t) => t.length > 0);
  /** Index of the next token to read. */
  let pos = 0;

  /** Parses a sequence at one level, until `)` (when nested) or the end of input. */
  const parseLevel = (nested: boolean): ProfileNode => {
    const elements: ProfileNode[] = [];
    let operator: '&' | '|' | undefined;
    let operandExpected = true;
    for (;;) {
      if (pos >= tokens.length) {
        wellFormed(!nested);
        break;
      }
      const token = tokens[pos++];
      if (token === '(') {
        wellFormed(operandExpected);
        elements.push(parseLevel(true));
        operandExpected = false;
      } else if (token === ')') {
        wellFormed(nested && !operandExpected);
        break;
      } else if (token === '&' || token === '|') {
        wellFormed(!operandExpected && (operator === undefined || operator === token));
        operator = token;
        operandExpected = true;
      } else if (token === '!') {
        wellFormed(operandExpected);
        elements.push(negate(parseOperand()));
        operandExpected = false;
      } else {
        wellFormed(operandExpected && !/\s/.test(token));
        elements.push((active) => active.has(token));
        operandExpected = false;
      }
    }
    wellFormed(elements.length > 0 && !operandExpected);
    const list = elements;
    return operator === '&' ? (a) => list.every((e) => e(a)) : (a) => list.some((e) => e(a));
  };

  /** Parses the single operand following `!`: a name or a parenthesised group. */
  const parseOperand = (): ProfileNode => {
    wellFormed(pos < tokens.length);
    const token = tokens[pos++];
    if (token === '(') return parseLevel(true);
    wellFormed(token !== ')' && token !== '&' && token !== '|' && token !== '!' && !/\s/.test(token));
    return (active) => active.has(token);
  };

  /** Wraps a node in a logical NOT. */
  const negate = (node: ProfileNode): ProfileNode => (a) => !node(a);

  return parseLevel(false);
}

/**
 * Profiles.of semantics: a comma list is OR; each item may use `!`, `&`, `|` and parentheses.
 * @param expression The expression text, e.g. `(dev | qa) & !prod`.
 * @param active The active profile names.
 * @returns Whether the expression matches, or undefined when it is malformed.
 */
export function matchesProfiles(expression: string, active: readonly string[]): boolean | undefined {
  try {
    const set = new Set(active);
    const items = expression.split(',');
    const nodes = items.map(parseExpression);
    return nodes.some((n) => n(set));
  } catch (e) {
    if (e instanceof MalformedExpression) return undefined;
    throw e;
  }
}

/** Inputs for profile resolution. */
export interface ProfileInputs {
  /** From the selection, already parsed (the `spring.profiles.active` equivalent). */
  selected: string[];
  /** `spring.profiles.include` values from loaded non-profile documents, in order. */
  includes: string[];
  /** `spring.profiles.group.<name>` mapped to its members. */
  groups: Record<string, string[]>;
  /** `spring.profiles.default`, else `['default']`. */
  defaultProfiles: string[];
}

/**
 * Expands groups depth-first like Boot's `Profiles.expandProfiles`, bounded and cycle-reporting.
 * @param seed Profiles to expand, in order.
 * @param groups Group definitions.
 * @param diagnostics Receives warnings for cycles and truncation.
 * @returns The unique expanded list.
 */
function expand(seed: readonly string[], groups: Record<string, string[]>, diagnostics: Diagnostic[]): string[] {
  const out = new Set<string>();
  const path = new Set<string>();
  let truncated = false;
  let invalid = false;
  /** Adds a profile and, depth-first, the members of its group; invalid names are skipped. */
  const visit = (name: string): void => {
    if (!isValidProfileName(name)) {
      invalid = true;
      return;
    }
    if (path.has(name)) {
      diagnostics.push({ severity: 'warning', message: `Profile group cycle involving '${name}'; ignoring the repeated reference` });
      return;
    }
    if (out.has(name)) return;
    if (out.size >= MAX_PROFILES) {
      truncated = true;
      return;
    }
    out.add(name);
    const members = Object.prototype.hasOwnProperty.call(groups, name) ? groups[name] : [];
    path.add(name);
    for (const member of members) visit(member);
    path.delete(name);
  };
  for (const name of seed) visit(name);
  if (invalid) {
    diagnostics.push({ severity: 'warning', message: 'Ignored an invalid profile name' });
  }
  if (truncated) {
    diagnostics.push({ severity: 'warning', message: `Profile expansion truncated at ${MAX_PROFILES} profiles` });
  }
  return [...out];
}

/**
 * Resolves the active profile list in Spring Boot's order. Source: `ConfigDataEnvironment.withProfiles`
 * passes `spring.profiles.include` as additional profiles to `Profiles`, whose `asUniqueItemList` puts them
 * BEFORE `spring.profiles.active`; groups then expand right after their owner (`expandProfiles`). With an
 * empty result the (expanded) default profiles apply.
 * @param inputs Selection, includes, groups and defaults.
 * @returns The active list and diagnostics (including an info line listing the active profiles).
 */
export function resolveProfiles(inputs: ProfileInputs): { active: string[]; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const seed = [...inputs.includes, ...inputs.selected];
  let active = expand(seed, inputs.groups, diagnostics);
  if (active.length === 0) active = expand(inputs.defaultProfiles, inputs.groups, diagnostics);
  diagnostics.push({ severity: 'info', message: `Active profiles: ${active.join(', ')}` });
  return { active, diagnostics };
}
