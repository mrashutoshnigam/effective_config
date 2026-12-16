import { describe, expect, it } from 'vitest';
import { singleEnvironmentGaps, templateGaps, type ConfigTemplate } from '../../src/engine/gaps';
import type { MergedEntry, SourceLocation } from '../../src/engine/types';

/** Builds a source location. */
function at(filePath: string, line = 0): SourceLocation {
  return { filePath, line, column: 0 };
}

/** Builds a merged entry won by a layer named after `layer`. */
function M(key: string, value: string | null, layer = 'l'): MergedEntry {
  return { key, value, winner: { layerId: layer, layerLabel: layer, layerIndex: 0, value, location: at(`/${layer}`), sensitive: false }, overridden: [], sensitive: false };
}

/** Builds a template declaring the given keys, one per line. */
function template(rule: ConfigTemplate['rule'], ...keys: string[]): ConfigTemplate {
  return { label: 'T', rule, entries: keys.map((key, line) => ({ key, value: '', location: at('/T', line) })) };
}

describe('templateGaps', () => {
  /** Validates the missing rule: only absent keys are gaps, pointing at their line in the template; case is ignored. */
  it('missing — lists declared keys the result does not have', () => {
    expect(templateGaps(template('missing', 'A', 'DB_HOST', 'C'), [M('a', '1'), M('C', 'x')])).toEqual([
      { kind: 'missing', key: 'DB_HOST', label: 'T', location: at('/T', 1) },
    ]);
  });

  /** Validates that a key set to an empty value is set, so it is not missing. */
  it('missing — an empty value counts as set', () => {
    expect(templateGaps(template('missing', 'A'), [M('A', '')])).toEqual([]);
  });

  /** Validates the blank rule: a declared key that stays blank (or only spaces) is a gap, a filled one is not. */
  it('blank — lists declared keys whose value is still blank', () => {
    const gaps = templateGaps(template('blank', 'Api:Key', 'Api:Url', 'Api:Name'), [M('Api:Key', ''), M('Api:Url', 'x'), M('Api:Name', '  ')]);
    expect(gaps.map((g) => [g.kind, g.key])).toEqual([['blank', 'Api:Key'], ['blank', 'Api:Name']]);
  });

  /** Validates that a key declared twice is reported once. */
  it('reports a repeated key once', () => {
    expect(templateGaps(template('missing', 'A', 'a'), [])).toHaveLength(1);
  });
});

describe('singleEnvironmentGaps', () => {
  /** Validates that a key of exactly one environment is listed with it and with the source that sets it. */
  it('lists keys that exactly one environment has', () => {
    const gaps = singleEnvironmentGaps([
      { environment: 'dev', entries: [M('All', '1'), M('Two', '1'), M('OnlyDev', '1', 'dev.json')] },
      { environment: 'qa', entries: [M('all', '2'), M('Two', '1')] },
      { environment: 'prod', entries: [M('All', '3')] },
    ]);
    expect(gaps).toEqual([{ kind: 'single', key: 'OnlyDev', environment: 'dev', label: 'dev.json', location: at('/dev.json') }]);
  });

  /** Validates that with a single environment nothing can be compared, so nothing is a gap. */
  it('finds nothing with fewer than two environments', () => {
    expect(singleEnvironmentGaps([{ environment: 'dev', entries: [M('A', '1')] }])).toEqual([]);
    expect(singleEnvironmentGaps([])).toEqual([]);
  });

  /** Validates that an empty section sets nothing: it is no gap itself, and does not hide that only one side has a value. */
  it('ignores empty sections', () => {
    const gaps = singleEnvironmentGaps([
      { environment: 'dev', entries: [M('Section', null), M('A', '1')] },
      { environment: 'prod', entries: [M('A', null)] },
    ]);
    expect(gaps.map((g) => g.key)).toEqual(['A']);
  });

  /** Validates the order: merge order of keys across environments. */
  it('sorts by key', () => {
    const gaps = singleEnvironmentGaps([{ environment: 'dev', entries: [M('B', '1')] }, { environment: 'prod', entries: [M('A', '1')] }]);
    expect(gaps.map((g) => g.key)).toEqual(['A', 'B']);
  });
});
