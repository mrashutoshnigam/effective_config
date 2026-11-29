/**
 * Spring Boot relaxed-binding key mapping.
 *
 * Every source spells a property differently (`myApp.firstName`, `my-app.first-name`,
 * `MY_APP_FIRSTNAME`, `a.b[0].c`). This module maps them to one canonical identity and
 * one display key so the engine merges them as a single key.
 *
 * References: Spring Boot `ConfigurationPropertyName` (canonical form),
 * `SystemEnvironmentPropertyMapper` (env var names) and
 * `DataObjectPropertyName.toDashedForm` (camelCase/underscore to dashed form).
 */

/** Matches a segment made only of digits (a list index). */
export const INDEX_PATTERN = /^\d+$/;

/**
 * Splits a Spring property name into raw segments.
 * `a.b[0].c` gives `a,b,0,c`; a bracketed non-numeric key (`map[a.b].x`) stays one segment.
 * @param name Property name in properties-file syntax.
 * @returns Raw (not case-folded) segments, without empty entries.
 */
export function parsePropertyName(name: string): string[] {
  const segments: string[] = [];
  let current = '';
  /** Appends the segment collected so far, if any, and starts a new one. */
  const flush = (): void => {
    if (current !== '') {
      segments.push(current);
    }
    current = '';
  };
  for (let i = 0; i < name.length; i++) {
    const ch = name[i];
    if (ch === '.') {
      flush();
    } else if (ch === '[') {
      const close = name.indexOf(']', i + 1);
      if (close < 0) {
        current += ch;
        continue;
      }
      flush();
      const inner = name.slice(i + 1, close);
      if (inner !== '') {
        segments.push(inner);
      }
      i = close;
    } else {
      current += ch;
    }
  }
  flush();
  return segments;
}

/**
 * Converts a `:`-joined key produced by `parseYamlLayer` into raw segments,
 * splitting dots and `[n]` inside each part as properties files do.
 * @param key `:`-joined YAML key, e.g. `spring:datasource.url`.
 * @returns Raw segments.
 */
export function yamlKeyToSegments(key: string): string[] {
  return key.split(':').flatMap((part) => parsePropertyName(part));
}

/**
 * Builds the canonical identity of a key: non-index segments are lower-cased with `-` and `_` removed.
 * @param segments Raw segments.
 * @returns `:`-joined canonical key.
 */
export function canonicalKey(segments: readonly string[]): string {
  return segments
    .map((s) => (INDEX_PATTERN.test(s) ? s : s.toLowerCase().replace(/[-_]/g, '')))
    .join(':');
}

/**
 * Converts a segment to its dashed form: camelCase to kebab-case and `_` to `-`
 * (after `DataObjectPropertyName.toDashedForm`).
 * @param segment Raw segment.
 * @returns Lower-case dashed segment; index segments are returned unchanged.
 */
function toDashed(segment: string): string {
  if (INDEX_PATTERN.test(segment)) {
    return segment;
  }
  let out = '';
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (ch === '_') {
      out += '-';
    } else if (ch !== ch.toLowerCase() && i > 0) {
      out += '-' + ch.toLowerCase();
    } else {
      out += ch.toLowerCase();
    }
  }
  return out;
}

/**
 * Computes the env var names Spring maps a property to
 * (`SystemEnvironmentPropertyMapper`): the modern form removes dashes, the legacy form turns them into `_`.
 * @param segments Raw segments.
 * @returns `[modern, legacy]` upper-case env names.
 */
export function envVarForms(segments: readonly string[]): string[] {
  const dashed = segments.map(toDashed);
  return [
    dashed.map((s) => s.replace(/-/g, '')).join('_').toUpperCase(),
    dashed.map((s) => s.replace(/-/g, '_')).join('_').toUpperCase(),
  ];
}

/**
 * Fallback split for an env var that matches no known key: lower-case segments on `_`.
 * Digit-only segments act as indexes.
 * @param name Env var name.
 * @returns Lower-case segments, without empty entries.
 */
export function envVarSegments(name: string): string[] {
  return name.toLowerCase().split('_').filter((s) => s !== '');
}

/** Hands out one display key per canonical key, the first form registered winning. */
export class SpringKeyRegistry {
  /** Canonical key to display key. */
  private readonly display = new Map<string, string>();
  /** Lower-case env var form to canonical key. */
  private readonly envForms = new Map<string, string>();
  /** Upper-case first `_` token of every registered env form. */
  private readonly topLevels = new Set<string>();

  /**
   * Registers a key and returns its display key.
   * @param segments Raw segments of the key.
   * @returns Display key (`:`-joined), that of the first form registered for the canonical key.
   */
  register(segments: readonly string[]): string {
    const canonical = canonicalKey(segments);
    const existing = this.display.get(canonical);
    if (existing !== undefined) {
      return existing;
    }
    const display = segments.join(':');
    this.display.set(canonical, display);
    for (const form of envVarForms(segments)) {
      this.envForms.set(form.toLowerCase(), canonical);
      this.topLevels.add(form.split('_')[0]);
    }
    return display;
  }

  /**
   * Finds the registered key an env var name maps to.
   * @param name Env var name.
   * @returns Display key, or undefined when no registered key has that env form.
   */
  matchEnvVar(name: string): string | undefined {
    const canonical = this.envForms.get(name.toLowerCase());
    return canonical === undefined ? undefined : this.display.get(canonical);
  }

  /**
   * Maps an env var to a display key, registering its `_` split when no known key matches.
   * @param name Env var name.
   * @returns Display key.
   */
  envVarKey(name: string): string {
    return this.matchEnvVar(name) ?? this.register(envVarSegments(name));
  }

  /**
   * Tells whether an env var belongs to a registered key's family (same first `_` token).
   * @param name Env var name.
   * @returns True when the first token equals that of a registered key's env form.
   */
  sharesTopLevel(name: string): boolean {
    return this.topLevels.has(name.split('_')[0].toUpperCase());
  }

  /**
   * Resolves a placeholder name (property or env style) to a registered display key.
   * @param name Placeholder name.
   * @returns Display key, or undefined when nothing registered matches.
   */
  lookup(name: string): string | undefined {
    const byProperty = this.display.get(canonicalKey(parsePropertyName(name)));
    if (byProperty !== undefined) {
      return byProperty;
    }
    return this.matchEnvVar(name) ?? this.display.get(canonicalKey(envVarSegments(name)));
  }
}
