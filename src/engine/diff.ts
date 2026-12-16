import { normalizeKey } from './keys';
import { compareFullKeys } from './merge';
import type { MergedEntry } from './types';

/** How a key differs between two merge results: only on the right, only on the left, or with another value. */
export const DIFF_STATUSES = ['added', 'removed', 'changed'] as const;

/** A kind of difference between two merge results. */
export type DiffStatus = (typeof DIFF_STATUSES)[number];

/** One key that differs between two merge results. */
export interface DiffEntry {
  /** Display-cased key, as the left side writes it when it has the key. */
  key: string;
  /** How the key differs. */
  status: DiffStatus;
  /** True when the key is sensitive on either side; both values must then be masked. */
  sensitive: boolean;
  /** The left entry; undefined for an added key. */
  left?: MergedEntry;
  /** The right entry; undefined for a removed key. */
  right?: MergedEntry;
}

/** The differences between two merge results. */
export interface ConfigDiff {
  /** The keys that differ, in merge order. */
  entries: DiffEntry[];
  /** Number of keys with the same value on both sides. */
  unchanged: number;
}

/**
 * Compares the effective values of two merge results. Keys match case-insensitively; which layer a value
 * comes from does not matter. Sensitive values are compared like any other, so the caller learns that a
 * secret differs without having to show it.
 * @param left Merged entries of the left side.
 * @param right Merged entries of the right side.
 * @returns The differing keys and the number of equal ones.
 */
export function diffEntries(left: MergedEntry[], right: MergedEntry[]): ConfigDiff {
  const unmatched = new Map(right.map((e) => [normalizeKey(e.key), e]));
  const entries: DiffEntry[] = [];
  let unchanged = 0;
  for (const l of left) {
    const norm = normalizeKey(l.key);
    const r = unmatched.get(norm);
    unmatched.delete(norm);
    if (r?.value === l.value) {
      unchanged++;
    } else {
      entries.push({ key: l.key, status: r ? 'changed' : 'removed', sensitive: l.sensitive || (r?.sensitive ?? false), left: l, right: r });
    }
  }
  for (const r of unmatched.values()) {
    entries.push({ key: r.key, status: 'added', sensitive: r.sensitive, right: r });
  }
  return { entries: entries.sort((a, b) => compareFullKeys(a.key, b.key)), unchanged };
}
