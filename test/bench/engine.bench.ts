import { bench, describe } from 'vitest';
import { mergeLayers } from '../../src/engine/merge';
import type { Layer } from '../../src/engine/types';
import { DEFAULT_MASK_PATTERNS } from '../../src/settings';
import { parseJsonLayer } from '../../src/sources/jsonLayer';

/**
 * Builds an indented JSON settings file.
 * @param keys Number of values, spread over nested sections.
 * @returns The file's text.
 */
function settingsJson(keys: number): string {
  const root: Record<string, Record<string, Record<string, string>>> = {};
  for (let i = 0; i < keys; i++) {
    ((root[`Section${i % 40}`] ??= {})[`Group${i % 7}`] ??= {})[`Setting${i}`] = `value ${i}`;
  }
  return JSON.stringify(root, null, 2);
}

describe.each([100, 1000, 5000])('%i keys', (keys) => {
  const json = settingsJson(keys);
  const { entries } = parseJsonLayer(json, '/appsettings.json');
  const layers = ['base', 'environment', 'local'].map((id): Layer => ({ id, label: id, kind: 'json', sensitive: false, entries }));

  /** Measures reading one JSON file, positions included. Expected: time grows in line with the number of keys. */
  bench('parse a JSON file', () => {
    parseJsonLayer(json, '/appsettings.json');
  });

  /** Measures merging three layers that define the same keys, with the default mask patterns. */
  bench('merge three layers', () => {
    mergeLayers(layers, [...DEFAULT_MASK_PATTERNS]);
  });
});
