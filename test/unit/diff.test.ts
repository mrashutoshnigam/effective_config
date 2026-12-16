import { describe, expect, it } from 'vitest';
import { diffEntries } from '../../src/engine/diff';
import type { MergedEntry } from '../../src/engine/types';

/** Builds a merged entry with the given key, value and sensitivity. */
function M(key: string, value: string | null, sensitive = false): MergedEntry {
  return { key, value, winner: { layerId: 'l', layerLabel: 'l', layerIndex: 0, value, sensitive }, overridden: [], sensitive };
}

/** Reduces a diff to `status key` strings. */
function summary(left: MergedEntry[], right: MergedEntry[]): string[] {
  return diffEntries(left, right).entries.map((e) => `${e.status} ${e.key}`);
}

describe('diffEntries', () => {
  /** Validates a key only on the right: status added, with no left entry. */
  it('added — the key exists only on the right', () => {
    const right = M('A', '1');
    expect(diffEntries([], [right])).toEqual({ entries: [{ key: 'A', status: 'added', sensitive: false, left: undefined, right }], unchanged: 0 });
  });

  /** Validates a key only on the left: status removed, with no right entry. */
  it('removed — the key exists only on the left', () => {
    const left = M('A', '1');
    expect(diffEntries([left], [])).toEqual({ entries: [{ key: 'A', status: 'removed', sensitive: false, left, right: undefined }], unchanged: 0 });
  });

  /** Validates that differing values give one changed entry holding both sides, and equal ones are only counted. */
  it('changed — both sides have the key with different values; equal keys are counted', () => {
    const r = diffEntries([M('A', '1'), M('B', 'same')], [M('A', '2'), M('B', 'same')]);
    expect(r.entries).toEqual([{ key: 'A', status: 'changed', sensitive: false, left: M('A', '1'), right: M('A', '2') }]);
    expect(r.unchanged).toBe(1);
  });

  /** Validates that equal secrets are not a difference. */
  it('masked-equal — equal sensitive values are unchanged', () => {
    expect(diffEntries([M('Pw', 's', true)], [M('Pw', 's', true)])).toEqual({ entries: [], unchanged: 1 });
  });

  /** Validates that differing secrets are a difference, flagged sensitive even when only one side is. */
  it('masked-different — a sensitive side makes the whole difference sensitive', () => {
    expect(diffEntries([M('Pw', 'a', true)], [M('Pw', 'b', true)]).entries[0]).toMatchObject({ status: 'changed', sensitive: true });
    expect(diffEntries([M('Pw', 'a')], [M('Pw', 'b', true)]).entries[0].sensitive).toBe(true);
    expect(diffEntries([M('Pw', 'a', true)], [M('Pw', 'b')]).entries[0].sensitive).toBe(true);
  });

  /** Validates that keys match ignoring case, as everywhere else, and show the left casing. */
  it('matches keys ignoring case', () => {
    expect(diffEntries([M('Db:Host', 'x')], [M('DB:HOST', 'x')])).toEqual({ entries: [], unchanged: 1 });
    expect(summary([M('Db:Host', 'x')], [M('DB:HOST', 'y')])).toEqual(['changed Db:Host']);
  });

  /** Validates that a value is compared as text: an empty section, an empty string and a missing key all differ. */
  it('tells an empty section from an empty string and from a missing key', () => {
    expect(summary([M('A', null)], [M('A', '')])).toEqual(['changed A']);
    expect(summary([M('A', null)], [])).toEqual(['removed A']);
    expect(diffEntries([M('A', null)], [M('A', null)]).unchanged).toBe(1);
  });

  /** Validates the order: the merge order of keys, numeric segments by number, whichever side a key comes from. */
  it('sorts by key like the merge does', () => {
    expect(summary([M('B', '1'), M('L:10', 'x')], [M('A', '1'), M('L:9', 'x')])).toEqual(['added A', 'removed B', 'added L:9', 'removed L:10']);
  });
});
