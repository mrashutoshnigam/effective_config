import { describe, it, expect } from 'vitest';
import { mergeLayers } from '../../src/engine/merge';
import { applyReplaceMerge, yamlValuesSource, type ValuesSource } from '../../src/sources/structuredValues';
import { parseSetValues } from '../../src/helm/setValues';

/**
 * Builds a values source from YAML text.
 * @param label Layer label, also used as file name and id.
 * @param text YAML text.
 * @returns The source.
 */
const yaml = (label: string, text: string): ValuesSource => yamlValuesSource({ id: label, label, kind: 'helmValues', filePath: `/c/${label}` }, text).source;

/**
 * Merges sources the Helm way and then with the engine.
 * @param sources Sources, lowest priority first.
 * @returns The merged values by key, the merged entries, and the diagnostics.
 */
const merge = (...sources: ValuesSource[]) => {
  const { layers, diagnostics } = applyReplaceMerge(sources, { tool: 'Helm', nullDeletes: true });
  const merged = mergeLayers(layers, []);
  return { values: Object.fromEntries(merged.map((e) => [e.key, e.value])), merged, diagnostics };
};

describe('yamlValuesSource', () => {
  /**
   * Validates the layer and shapes read from a values file. Expected: the layer carries the given id,
   * label, kind and file, entries are located, and shapes tell maps, sequences, scalars and nulls apart
   * under lower-cased keys.
   */
  it('builds a located layer and the shape of every key', () => {
    const { source, diagnostics } = yamlValuesSource({ id: 'v', label: 'values.yaml', kind: 'helmValues', filePath: '/c/values.yaml' }, 'Image:\n  tag: v1\nlist: [a]\nnone: ~\nempty: {}\n');
    expect(source.layer).toMatchObject({ id: 'v', label: 'values.yaml', kind: 'helmValues', sensitive: false, filePath: '/c/values.yaml' });
    expect(source.layer.entries[0].location).toEqual({ filePath: '/c/values.yaml', line: 1, column: 7 });
    expect([...source.shapes.entries()]).toEqual(expect.arrayContaining([
      ['image', 'map'], ['image:tag', 'scalar'], ['list', 'seq'], ['list:0', 'scalar'], ['none', 'null'], ['empty', 'map'],
    ]));
    expect(diagnostics).toEqual([]);
  });

  /**
   * Validates a broken file. Expected: no entries, no shapes, and the parser's error.
   */
  it('reports a parse error with an empty layer', () => {
    const { source, diagnostics } = yamlValuesSource({ id: 'v', label: 'values.yaml', kind: 'helmValues', filePath: '/c/values.yaml' }, 'a: "x\n');
    expect(source.layer.entries).toEqual([]);
    expect(source.shapes.size).toBe(0);
    expect(diagnostics[0].severity).toBe('error');
  });
});

describe('applyReplaceMerge', () => {
  /**
   * Validates that maps merge key by key and scalars override with an override chain, as in every
   * ecosystem. Expected: `image.repository` from the base, `image.tag` from the override with the base
   * value in its chain, and no diagnostics.
   */
  it('merges maps and overrides scalars with provenance', () => {
    const { values, merged, diagnostics } = merge(
      yaml('values.yaml', 'image:\n  repository: nginx\n  tag: "1.0"\n'),
      yaml('values-prod.yaml', 'image:\n  tag: "2.0"\n'),
    );
    expect(values).toEqual({ 'image:repository': 'nginx', 'image:tag': '2.0' });
    const tag = merged.find((e) => e.key === 'image:tag')!;
    expect(tag.winner.layerLabel).toBe('values-prod.yaml');
    expect(tag.overridden.map((c) => c.layerLabel)).toEqual(['values.yaml']);
    expect(diagnostics).toEqual([]);
  });

  /**
   * Validates the core Helm rule that differs from .NET: a list replaces the lower list whole instead
   * of merging by index. Expected: only the override's single item survives (not item 1 of the base),
   * and one info names the key and the override and says lists are not merged by index.
   */
  it('replaces lists whole instead of merging them by index', () => {
    const { values, diagnostics } = merge(
      yaml('values.yaml', 'tolerations:\n  - key: a\n  - key: b\n'),
      yaml('values-prod.yaml', 'tolerations:\n  - key: c\n'),
    );
    expect(values).toEqual({ 'tolerations:0:key': 'c' });
    expect(diagnostics).toEqual([{
      severity: 'info',
      message: 'tolerations in values-prod.yaml replaces the value from values.yaml: Helm replaces lists and non-map values whole instead of merging them by index as .NET does',
      location: { filePath: '/c/values-prod.yaml', line: 1, column: 9 },
    }]);
  });

  /**
   * Validates that an empty list also replaces. Expected: the base items are gone and the key shows the
   * override's empty list.
   */
  it('lets an empty list clear the lower list', () => {
    const { values } = merge(yaml('values.yaml', 'args: [a, b]\n'), yaml('values-prod.yaml', 'args: []\n'));
    expect(values).toEqual({ args: null });
  });

  /**
   * Validates type changes. Expected: a scalar over a map drops the map's children, and a map over a
   * scalar drops the scalar, so neither leaves a stray value behind.
   */
  it('replaces a map with a scalar and a scalar with a map', () => {
    expect(merge(yaml('values.yaml', 'resources:\n  limits:\n    cpu: 1\n'), yaml('o.yaml', 'resources: none\n')).values).toEqual({ resources: 'none' });
    expect(merge(yaml('values.yaml', 'resources: none\n'), yaml('o.yaml', 'resources:\n  cpu: 1\n')).values).toEqual({ 'resources:cpu': '1' });
  });

  /**
   * Validates that an empty map merges rather than replaces, as Helm's mergeMaps does. Expected: the
   * base children survive under `{}`.
   */
  it('keeps lower values under an empty map', () => {
    expect(merge(yaml('values.yaml', 'labels:\n  app: web\n'), yaml('o.yaml', 'labels: {}\n')).values).toEqual({ labels: null, 'labels:app': 'web' });
  });

  /**
   * Validates Helm's documented deletion: `null` in an override removes the key and everything below it.
   * Expected: the key is gone, and one info says it was removed; no value is quoted.
   */
  it('deletes a key set to null in an override', () => {
    const { values, diagnostics } = merge(
      yaml('values.yaml', 'ingress:\n  enabled: true\n  hosts: [a]\nkeep: 1\n'),
      yaml('o.yaml', 'ingress: null\n'),
    );
    expect(values).toEqual({ keep: '1' });
    expect(diagnostics.map((d) => d.message)).toEqual(['ingress is null in o.yaml: Helm removes the key and the values below it']);
  });

  /**
   * Validates that a null in the chart's own values.yaml is kept as an empty value, and a null for a key
   * no lower layer sets stays too. Expected: both keys present with empty values and no diagnostics.
   */
  it('keeps nulls that delete nothing', () => {
    const { values, diagnostics } = merge(yaml('values.yaml', 'a: ~\n'), yaml('o.yaml', 'b: null\n'));
    expect(values).toEqual({ a: '', b: '' });
    expect(diagnostics).toEqual([]);
  });

  /**
   * Validates the order across three layers and --set. Expected: a middle file's list is replaced by
   * --set, whose info has no location; the --set index syntax still replaces the whole chart list.
   */
  it('applies --set last, replacing lists even through an index path', () => {
    const set = parseSetValues(['hosts[0]=c.example']).source;
    const { values, diagnostics } = merge(
      yaml('values.yaml', 'hosts: [a.example, b.example]\n'),
      yaml('values-prod.yaml', 'replicas: 2\n'),
      set,
    );
    expect(values).toEqual({ 'hosts:0': 'c.example', replicas: '2' });
    expect(diagnostics).toEqual([{ severity: 'info', message: 'hosts in --set replaces the value from values.yaml: Helm replaces lists and non-map values whole instead of merging them by index as .NET does' }]);
  });

  /**
   * Validates that replacements are found per pair of layers and reported once per replacing key,
   * naming every layer that lost values. Expected: the top file replaces both lower lists in one info.
   */
  it('names every replaced layer in one diagnostic', () => {
    const { values, diagnostics } = merge(yaml('values.yaml', 'l: [1, 2, 3]\n'), yaml('a.yaml', 'l: [4, 5]\n'), yaml('b.yaml', 'l: [6]\n'));
    expect(values).toEqual({ 'l:0': '6' });
    expect(diagnostics.map((d) => d.message)).toEqual([
      'l in b.yaml replaces the value from values.yaml, a.yaml: Helm replaces lists and non-map values whole instead of merging them by index as .NET does',
    ]);
  });

  /**
   * Validates that the input layers are not mutated, so a caller may reuse them. Expected: the base
   * layer still holds both items after a merge that replaced them.
   */
  it('does not mutate the input layers', () => {
    const base = yaml('values.yaml', 'l: [1, 2]\n');
    merge(base, yaml('o.yaml', 'l: [3]\n'));
    expect(base.layer.entries).toHaveLength(2);
  });

  /**
   * Validates the rules of tools where `null` is an ordinary value (Viper, config-rs). Expected: a null
   * scalar overrides the lower scalar with an override chain, a null over a map replaces the map like
   * any scalar, nothing is deleted, and the notes name the tool.
   */
  it('treats null as a plain value when the tool does not delete', () => {
    const { layers, diagnostics } = applyReplaceMerge(
      [yaml('config.yaml', 'a: 1\nb:\n  c: 2\n'), yaml('config.prod.yaml', 'a: ~\nb: null\n')],
      { tool: 'Viper', nullDeletes: false },
    );
    const merged = mergeLayers(layers, []);
    expect(merged.map((e) => [e.key, e.value, e.overridden.length])).toEqual([['a', '', 1], ['b', '', 0]]);
    expect(diagnostics.map((d) => d.message)).toEqual([
      'b in config.prod.yaml replaces the value from config.yaml: Viper replaces lists and non-map values whole instead of merging them by index as .NET does',
    ]);
  });
});
