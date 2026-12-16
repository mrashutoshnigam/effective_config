import { normalizeKey } from './keys';
import { compareFullKeys } from './merge';
import type { Diagnostic, LayerEntry, MergedEntry, SourceLocation } from './types';

/**
 * Why a key is a gap: `missing` from the result although a template declares it, still `blank` as the
 * template left it, or set in a `single` environment only.
 */
export type GapKind = 'missing' | 'blank' | 'single';

/** The keys a project declares for every environment to set. */
export interface ConfigTemplate {
  /** Name of the declaring file, e.g. `.env.example`. */
  label: string;
  /** When a declared key is a gap: when it is absent, or when its value is blank. */
  rule: 'missing' | 'blank';
  /** The declared keys with their positions; values are ignored. */
  entries: LayerEntry[];
  /** Problems met while reading the file; absent when building the layers reports them already. */
  diagnostics?: Diagnostic[];
}

/** A key that some environment probably lacks. Holds no value, so it is safe to show for secrets. */
export interface Gap {
  /** Why the key is a gap. */
  kind: GapKind;
  /** The key. */
  key: string;
  /** The one environment that sets the key, for `single`. */
  environment?: string;
  /** Name of the source declaring or setting the key. */
  label: string;
  /** Where the source does so, when known. */
  location?: SourceLocation;
}

/** The merged configuration of one environment. */
export interface EnvironmentResult {
  /** Environment name. */
  environment: string;
  /** Its merged entries. */
  entries: MergedEntry[];
}

/**
 * Lists the declared keys that a merge result lacks or leaves blank, depending on the template's rule.
 * @param template The declared keys.
 * @param entries Merged entries of the environment to check.
 * @returns One gap per key (case-insensitive), in template order.
 */
export function templateGaps(template: ConfigTemplate, entries: MergedEntry[]): Gap[] {
  const values = new Map(entries.map((e) => [normalizeKey(e.key), e.value]));
  const gaps = new Map<string, Gap>();
  for (const { key, location } of template.entries) {
    const norm = normalizeKey(key);
    const isGap = template.rule === 'missing' ? !values.has(norm) : (values.get(norm) ?? '').trim() === '';
    if (isGap && !gaps.has(norm)) {
      gaps.set(norm, { kind: template.rule, key, label: template.label, location });
    }
  }
  return [...gaps.values()];
}

/**
 * Lists the keys that exactly one of several environments sets. Empty sections set nothing.
 * @param results Merge results of at least two environments; fewer give no gaps.
 * @returns One gap per key, in merge order.
 */
export function singleEnvironmentGaps(results: EnvironmentResult[]): Gap[] {
  if (results.length < 2) {
    return [];
  }
  const owners = new Map<string, Gap | undefined>();
  for (const { environment, entries } of results) {
    for (const { key, value, winner } of entries) {
      if (value === null) {
        continue;
      }
      const norm = normalizeKey(key);
      owners.set(norm, owners.has(norm) ? undefined : { kind: 'single', key, environment, label: winner.layerLabel, location: winner.location });
    }
  }
  return [...owners.values()].filter((g): g is Gap => g !== undefined).sort((a, b) => compareFullKeys(a.key, b.key));
}
