import { describe, expect, it } from 'vitest';
import { mergeLayers } from '../../src/engine/merge';
import type { Layer, LayerEntry } from '../../src/engine/types';

/** Builds a layer from a key/value record (insertion order = source order). */
function L(
  id: string,
  record: Record<string, string | null>,
  opts: { sensitive?: boolean; label?: string } = {},
): Layer {
  const entries: LayerEntry[] = Object.entries(record).map(([key, value]) => ({ key, value }));
  return { id, label: opts.label ?? id.toUpperCase(), kind: 'json', sensitive: opts.sensitive ?? false, entries };
}

describe('mergeLayers', () => {
  it('overrides lower layer value — winner is dev, base in overridden', () => {
    const r = mergeLayers([L('base', { 'A:B': '1' }), L('dev', { 'a:b': '2' })], []);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({
      key: 'A:B',
      value: '2',
      winner: { layerId: 'dev' },
      overridden: [{ layerId: 'base', value: '1' }],
    });
  });

  it('keeps lowest-layer display casing when an env var differs only in case', () => {
    const r = mergeLayers(
      [L('base', { 'Logging:LogLevel:Default': 'Info' }), L('env', { 'LOGGING:LOGLEVEL:DEFAULT': 'Debug' })],
      [],
    );
    expect(r).toHaveLength(1);
    expect(r[0].key).toBe('Logging:LogLevel:Default');
    expect(r[0].value).toBe('Debug');
  });

  it('merges arrays by index — values x,b,c', () => {
    const r = mergeLayers(
      [L('base', { 'Arr:0': 'a', 'Arr:1': 'b', 'Arr:2': 'c' }), L('dev', { 'Arr:0': 'x' })],
      [],
    );
    expect(r.map((e) => e.value)).toEqual(['x', 'b', 'c']);
  });

  it('returns [] for an empty layer list', () => {
    expect(mergeLayers([], ['*Key*'])).toEqual([]);
  });

  it('returns [] when layers have no entries', () => {
    expect(mergeLayers([L('a', {})], [])).toEqual([]);
  });

  it('marks entry sensitive when the winner layer is sensitive', () => {
    const r = mergeLayers([L('base', { Plain: '1' }), L('sec', { Plain: '2' }, { sensitive: true })], []);
    expect(r[0].sensitive).toBe(true);
  });

  it('overridden secret-layer value makes entry sensitive — entry and that contribution flagged', () => {
    const r = mergeLayers([L('sec', { Plain: '1' }, { sensitive: true }), L('dev', { Plain: '2' })], []);
    expect(r[0].sensitive).toBe(true);
    expect(r[0].overridden[0].sensitive).toBe(true);
    expect(r[0].winner.sensitive).toBe(false);
  });

  it('marks entry sensitive when the key matches a mask pattern', () => {
    const r = mergeLayers([L('base', { 'Db:Password': 'x', 'Db:Host': 'h' })], ['*Password*']);
    expect(r.find((e) => e.key === 'Db:Password')?.sensitive).toBe(true);
    expect(r.find((e) => e.key === 'Db:Host')?.sensitive).toBe(false);
  });

  it('orders overridden oldest first across three layers', () => {
    const r = mergeLayers([L('a', { K: '1' }), L('b', { K: '2' }), L('c', { K: '3' })], []);
    expect(r[0].winner.layerId).toBe('c');
    expect(r[0].overridden.map((o) => o.layerId)).toEqual(['a', 'b']);
  });

  it('copies layer label and entry location into contributions', () => {
    const location = { filePath: 'f.json', line: 1, column: 2 };
    const layer: Layer = {
      id: 'base',
      label: 'Base File',
      kind: 'json',
      sensitive: false,
      entries: [{ key: 'K', value: 'v', location }],
    };
    const r = mergeLayers([layer], []);
    expect(r[0].winner).toEqual({ layerId: 'base', layerLabel: 'Base File', layerIndex: 0, value: 'v', location, sensitive: false });
    expect(r[0].overridden).toEqual([]);
  });

  it('lets the later entry win within a single layer — earlier goes to overridden', () => {
    const r = mergeLayers([L('env', { 'A:B': '1', 'a:b': '2' })], []);
    expect(r).toHaveLength(1);
    expect(r[0].key).toBe('A:B');
    expect(r[0].value).toBe('2');
    expect(r[0].overridden).toMatchObject([{ layerId: 'env', value: '1' }]);
  });

  it('treats null as a normal value — it can win and be overridden', () => {
    const won = mergeLayers([L('a', { S: 'x' }), L('b', { S: null })], []);
    expect(won[0].value).toBeNull();
    expect(won[0].overridden[0].value).toBe('x');
    const lost = mergeLayers([L('a', { S: null }), L('b', { S: 'y' })], []);
    expect(lost[0].value).toBe('y');
    expect(lost[0].overridden[0].value).toBeNull();
  });

  it('sorts keys per segment — numeric by value, text case-insensitively, prefix first', () => {
    const r = mergeLayers(
      [L('a', { 'A:B': '1', 'Arr:10': '1', 'Arr:2': '1', A: '1', b: '1', 'Arr:x': '1' })],
      [],
    );
    expect(r.map((e) => e.key)).toEqual(['A', 'A:B', 'Arr:2', 'Arr:10', 'Arr:x', 'b']);
  });

  describe('references', () => {
    /** Builds a layer from full entries (allows references). */
    function R(id: string, entries: LayerEntry[], sensitive = false): Layer {
      return { id, label: id.toUpperCase(), kind: 'dotenv', sensitive, entries };
    }

    it('value expanded from a pattern-matched key is sensitive — DATABASE_URL masked', () => {
      const r = mergeLayers(
        [R('f', [{ key: 'DATABASE_URL', value: 'pg://u:pw@h', references: ['DB_PASSWORD'] }, { key: 'DB_PASSWORD', value: 'pw' }])],
        ['*Password*'],
      );
      expect(r.find((e) => e.key === 'DATABASE_URL')!.sensitive).toBe(true);
    });

    it('transitive reference to a sensitive-layer key is sensitive — A -> B -> C(secret layer) makes A and B sensitive', () => {
      const r = mergeLayers(
        [
          R('s', [{ key: 'C', value: 'x' }], true),
          R('f', [{ key: 'A', value: 'ab', references: ['B'] }, { key: 'B', value: 'b', references: ['C'] }]),
        ],
        [],
      );
      expect(r.find((e) => e.key === 'A')!.sensitive).toBe(true);
      expect(r.find((e) => e.key === 'B')!.sensitive).toBe(true);
    });

    it('reference cycle terminates — A<->B not sensitive', () => {
      const r = mergeLayers(
        [R('f', [{ key: 'A', value: '1', references: ['B'] }, { key: 'B', value: '2', references: ['A'] }])],
        [],
      );
      expect(r.map((e) => e.sensitive)).toEqual([false, false]);
    });

    it('reference cycle with a sensitive member marks the whole cycle sensitive', () => {
      const r = mergeLayers(
        [R('f', [{ key: 'A', value: '1', references: ['B'] }, { key: 'B', value: '2', references: ['A', 'Secret'] }])],
        ['Secret'],
      );
      expect(r.map((e) => e.sensitive)).toEqual([true, true]);
    });

    it('unknown references are ignored — A referencing a missing key and a non-sensitive key stays not sensitive', () => {
      const r = mergeLayers(
        [R('f', [{ key: 'A', value: '1', references: ['db_password', 'missing'] }, { key: 'DB_PASSWORD', value: 'p' }])],
        [],
      );
      expect(r.find((e) => e.key === 'A')!.sensitive).toBe(false);
    });

    it('references match case-insensitively — lower-case ref to a sensitive-layer key makes A sensitive', () => {
      const r = mergeLayers(
        [R('s', [{ key: 'DB_PASSWORD', value: 'p' }], true), R('f', [{ key: 'A', value: '1', references: ['db_password'] }])],
        [],
      );
      expect(r.find((e) => e.key === 'A')!.sensitive).toBe(true);
    });

    it('references copied onto contributions — winner and overridden keep their own references', () => {
      const r = mergeLayers(
        [R('a', [{ key: 'K', value: '1', references: ['X'] }]), R('b', [{ key: 'K', value: '2', references: ['Y', 'Z'] }])],
        [],
      );
      expect(r[0].winner.references).toEqual(['Y', 'Z']);
      expect(r[0].overridden[0].references).toEqual(['X']);
    });
  });

  /** Validates the allowlist: a key matching both a mask pattern and an unmask pattern is not sensitive. */
  it('unmask pattern beats a mask pattern — Api:Key shown, Api:Secret still masked', () => {
    const r = mergeLayers([L('a', { 'Api:Key': 'k', 'Api:Secret': 's' })], ['Api:*'], { unmask: ['Api:Key'] });
    expect(r.find((e) => e.key === 'Api:Key')?.sensitive).toBe(false);
    expect(r.find((e) => e.key === 'Api:Secret')?.sensitive).toBe(true);
  });

  /** Validates that the allowlist never overrides a secret layer: layer.sensitive stays sensitive. */
  it('unmask pattern does not unmask a secret layer', () => {
    const r = mergeLayers([L('sec', { 'Api:Key': 'k' }, { sensitive: true })], ['Api:*'], { unmask: ['Api:*'] });
    expect(r[0].sensitive).toBe(true);
  });

  /** Validates an entry its provider marked. Expected: it stays sensitive despite the allowlist; its neighbour is not. */
  it('a sensitive entry is masked in a layer that is not', () => {
    const layer: Layer = { id: 'a', label: 'A', kind: 'json', sensitive: false, entries: [{ key: 'Port', value: '1' }, { key: 'Url', value: 'x', sensitive: true }] };
    expect(mergeLayers([layer], [], { unmask: ['*'] }).map((e) => [e.key, e.sensitive])).toEqual([['Port', false], ['Url', true]]);
  });

  /** Validates that unmask does not hide taint from references: the expansion of a masked key stays masked. */
  it('unmask pattern does not unmask a value expanded from a masked key', () => {
    const layer: Layer = { id: 'a', label: 'A', kind: 'json', sensitive: false, entries: [
      { key: 'DbPassword', value: 'p' },
      { key: 'Url', value: 'x:p', references: ['DbPassword'] },
    ] };
    const r = mergeLayers([layer], ['*Password*'], { unmask: ['Url'] });
    expect(r.find((e) => e.key === 'Url')?.sensitive).toBe(true);
    expect(mergeLayers([layer], ['*Password*'], { unmask: ['Url', 'DbPassword'] }).find((e) => e.key === 'Url')?.sensitive).toBe(false);
  });

  /** Validates opt-in value-shape masking: a JWT value is sensitive under any key; off by default. */
  it('masks a JWT value when the jwt shape is enabled', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const layers = [L('a', { Token: jwt, Name: 'x' })];
    expect(mergeLayers(layers, []).every((e) => !e.sensitive)).toBe(true);
    const r = mergeLayers(layers, [], { shapes: ['jwt'] });
    expect(r.find((e) => e.key === 'Token')?.sensitive).toBe(true);
    expect(r.find((e) => e.key === 'Name')?.sensitive).toBe(false);
  });

  /** Validates that the allowlist also beats value-shape masking. */
  it('a value shape in an overridden layer masks the whole entry', () => {
    const r = mergeLayers([L('a', { Id: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b' }), L('b', { Id: 'x' })], [], { shapes: ['highEntropy'] });
    expect(r[0].sensitive).toBe(true);
  });

  it('unmask pattern beats a value-shape mask', () => {
    const r = mergeLayers([L('a', { Token: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b' })], [], { shapes: ['highEntropy'], unmask: ['Token'] });
    expect(r[0].sensitive).toBe(false);
  });
});
