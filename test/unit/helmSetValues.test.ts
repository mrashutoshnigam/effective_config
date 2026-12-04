import { describe, it, expect } from 'vitest';
import { parseSetValues } from '../../src/helm/setValues';

/**
 * Parses `--set` entries and lists the resulting entries.
 * @param entries The `--set` values, in order.
 * @returns `[key, value]` pairs of the layer.
 */
const pairs = (...entries: string[]) => parseSetValues(entries).source.layer.entries.map((e) => [e.key, e.value]);

/**
 * Parses `--set` entries and lists the resulting shapes.
 * @param entries The `--set` values, in order.
 * @returns The shape map as plain pairs.
 */
const shapes = (...entries: string[]) => [...parseSetValues(entries).source.shapes.entries()];

describe('parseSetValues', () => {
  /**
   * Validates the basic `--set` grammar: dotted paths and comma-separated pairs. Expected: one entry per
   * leaf with `:`-joined keys and values kept as written; the layer is `--set`, not sensitive, unlocated.
   */
  it('reads dotted paths and comma-separated pairs', () => {
    const { source, diagnostics } = parseSetValues(['image.tag=v2,replicaCount=3']);
    expect(source.layer).toMatchObject({ id: 'helmSet', label: '--set', kind: 'helmSet', sensitive: false });
    expect(source.layer.entries.map((e) => [e.key, e.value, e.location])).toEqual([
      ['image:tag', 'v2', undefined],
      ['replicaCount', '3', undefined],
    ]);
    expect(diagnostics).toEqual([]);
  });

  /**
   * Validates Helm's list literal. Expected: `{a,b}` becomes a sequence with indexed items, and `{}` an
   * empty sequence entry with a null value, both with shape `seq`.
   */
  it('reads {a,b} list literals and empty lists', () => {
    expect(pairs('hosts={a.example,b.example}', 'empty={}')).toEqual([
      ['hosts:0', 'a.example'],
      ['hosts:1', 'b.example'],
      ['empty', null],
    ]);
    expect(shapes('hosts={a,b}')).toEqual([['hosts', 'seq'], ['hosts:0', 'scalar'], ['hosts:1', 'scalar']]);
  });

  /**
   * Validates index paths. Expected: `a[0].name` builds a list of maps, and `a[1]=x` in a later entry
   * extends the same list, because Helm parses every `--set` into one map; gaps become null items.
   */
  it('reads index paths into one list across entries, padding gaps with null', () => {
    expect(pairs('env[0].name=A', 'env[0].value=1', 'ports[2]=80')).toEqual([
      ['env:0:name', 'A'],
      ['env:0:value', '1'],
      ['ports:0', ''],
      ['ports:1', ''],
      ['ports:2', '80'],
    ]);
    expect(shapes('ports[1]=80')).toEqual([['ports', 'seq'], ['ports:0', 'null'], ['ports:1', 'scalar']]);
  });

  /**
   * Validates nested indexes. Expected: `m[0][1]=x` builds a list inside a list.
   */
  it('reads nested indexes', () => {
    expect(pairs('m[0][1]=x')).toEqual([['m:0:0', ''], ['m:0:1', 'x']]);
  });

  /**
   * Validates escapes. Expected: `\.` keeps a dot inside a key (annotation names), `\,` keeps a comma in
   * a value, and `=` after the first is part of the value.
   */
  it('honours \\. and \\, escapes and keeps later = in the value', () => {
    expect(pairs('podAnnotations.prometheus\\.io/scrape=true', 'args=a\\,b', 'query=x=y')).toEqual([
      ['podAnnotations:prometheus.io/scrape', 'true'],
      ['args', 'a,b'],
      ['query', 'x=y'],
    ]);
  });

  /**
   * Validates null, which deletes a key in Helm. Expected: `null` in any case gives shape `null` and an
   * empty value; an empty value stays an empty string with shape `scalar`.
   */
  it('marks null values, case-insensitively', () => {
    expect(pairs('a=null', 'b=NULL', 'c=')).toEqual([['a', ''], ['b', ''], ['c', '']]);
    expect(shapes('a=null', 'c=')).toEqual([['a', 'null'], ['c', 'scalar']]);
  });

  /**
   * Validates that later entries win, as `ParseInto` overwrites. Expected: `a=1` then `a=2` gives one
   * entry `2`; `a.b=1` then `a=x` replaces the map with the scalar, and `a=x` then `a.b=1` the reverse.
   */
  it('lets a later entry overwrite an earlier one, changing its type', () => {
    expect(pairs('a=1', 'a=2')).toEqual([['a', '2']]);
    expect(pairs('a.b=1', 'a=x')).toEqual([['a', 'x']]);
    expect(pairs('a=x', 'a.b=1')).toEqual([['a:b', '1']]);
    expect(pairs('l={x,y,z}', 'l={q}')).toEqual([['l:0', 'q']]);
  });

  /**
   * Validates that keys are case-sensitive as in Helm. Expected: `Image` and `image` stay two keys.
   */
  it('keeps keys case-sensitive', () => {
    expect(pairs('image=a', 'Image=b')).toEqual([['image', 'a'], ['Image', 'b']]);
  });

  /**
   * Validates error handling: Helm rejects the whole command, so a bad entry is skipped with an error
   * that names its position but never quotes it, since it may hold a secret. Expected: one error per bad
   * entry and the good entries kept.
   */
  it.each([
    ['a key without a value', 'password'],
    ['an empty key', '=x'],
    ['an unterminated list', 'a={x,y'],
    ['a bad index', 'a[x]=1'],
    ['an unterminated index', 'a[1=1'],
    ['a negative index', 'a[-1]=1'],
    ['an index above the limit', 'a[70000]=1'],
    ['text after a list', 'a={x}y'],
    ['text after an index', 'a[0]x=1'],
  ])('reports %s without quoting it', (_name, bad) => {
    const { source, diagnostics } = parseSetValues(['ok=1', bad]);
    expect(source.layer.entries.map((e) => [e.key, e.value])).toEqual([['ok', '1']]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].severity).toBe('error');
    expect(diagnostics[0].message).toMatch(/^effectiveConfig\.helm\.set entry 2: /);
    expect(diagnostics[0].message).not.toContain(bad);
  });

  /**
   * Validates that a malformed entry is skipped whole, as Helm rejects the whole flag: a valid pair
   * before the bad one in the same entry must not leak into the result. Expected: only the other
   * entry's value, and one error for entry 2.
   */
  it('skips an entry whole when a later pair in it is malformed', () => {
    const { source, diagnostics } = parseSetValues(['ok=1', 'leak=1,bad']);
    expect(source.layer.entries.map((e) => [e.key, e.value])).toEqual([['ok', '1']]);
    expect(diagnostics.map((d) => d.message)).toEqual(['effectiveConfig.helm.set entry 2: key has no value']);
  });

  /**
   * Validates that an empty setting yields an empty layer. Expected: no entries, no shapes, no problems.
   */
  it('returns an empty layer for no entries', () => {
    const { source, diagnostics } = parseSetValues([]);
    expect(source.layer.entries).toEqual([]);
    expect(source.shapes.size).toBe(0);
    expect(diagnostics).toEqual([]);
  });
});
