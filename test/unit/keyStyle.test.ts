import { describe, it, expect } from 'vitest';
import { formatEnvVarName, formatKeyPath } from '../../src/engine/keys';
import { toEnvLines } from '../../src/engine/export';
import { copyText } from '../../src/panel/actions';
import { PanelSession } from '../../src/panel/session';
import type { Layer, MergedEntry } from '../../src/engine/types';
import type { ConfigProvider, LayerBuild, ProjectDescription, ProjectInfo } from '../../src/provider';

/** Builds a minimal merged entry for the given key and value. */
function entry(key: string, value: string | null = 'x'): MergedEntry {
  return { key, value, sensitive: false } as unknown as MergedEntry;
}

/** Validates display of engine keys as property paths in the spring key style. */
describe('formatKeyPath', () => {
  /**
   * Validates the spring style: `:` becomes `.` and numeric segments become `[n]`.
   * Expected: dotted paths with bracketed indexes.
   */
  it('joins segments with dots and brackets numeric segments in spring style', () => {
    expect(formatKeyPath('spring:datasource:url', 'spring')).toBe('spring.datasource.url');
    expect(formatKeyPath('my:list:0:name', 'spring')).toBe('my.list[0].name');
  });

  /**
   * Validates the dotted style, which matches the `--set` path syntax: dots between segments, `[n]` for
   * sequence indexes, and `\.` for a dot inside a key such as an annotation name.
   * Expected: `image.tag`, `tolerations[0].key` and `podAnnotations.prometheus\.io/scrape`.
   */
  it('writes --set paths in dotted style, escaping dots inside segments', () => {
    expect(formatKeyPath('image:tag', 'dotted')).toBe('image.tag');
    expect(formatKeyPath('tolerations:0:key', 'dotted')).toBe('tolerations[0].key');
    expect(formatKeyPath('podAnnotations:prometheus.io/scrape', 'dotted')).toBe('podAnnotations.prometheus\\.io/scrape');
  });

  /**
   * Validates that without a style the key is returned untouched.
   * Expected: `A:B:0` unchanged.
   */
  it('returns the key unchanged without a style', () => {
    expect(formatKeyPath('A:B:0')).toBe('A:B:0');
  });
});

/** Validates environment variable names derived from engine keys in the spring key style. */
describe('formatEnvVarName', () => {
  /**
   * Validates Spring's env form: upper-case, `_` joined, dashes removed.
   * Expected: `SPRING_DATASOURCE_URL` and `MYAPP_LIST_0`.
   */
  it('produces the Spring env form in spring style', () => {
    expect(formatEnvVarName('spring:datasource:url', '_', 'spring')).toBe('SPRING_DATASOURCE_URL');
    expect(formatEnvVarName('my-app:list:0', '_', 'spring')).toBe('MYAPP_LIST_0');
  });

  /**
   * Validates that the dotted style has no environment form of its own, since Helm values are not read
   * from the environment. Expected: the separator conversion, `image__tag`.
   */
  it('uses the separator conversion in dotted style', () => {
    expect(formatEnvVarName('image:tag', '__', 'dotted')).toBe('image__tag');
  });

  /**
   * Validates the default path delegates to the separator-based conversion.
   * Expected: `A__B`.
   */
  it('uses the separator conversion without a style', () => {
    expect(formatEnvVarName('A:B', '__')).toBe('A__B');
  });
});

/** Validates that copying a key path or env var name honors the key style. */
describe('copyText with keyStyle', () => {
  /** One entry with an indexed key. */
  const entries = [entry('my:list:0:name')];

  /**
   * Validates copy of key path and env var name for a path that has an entry.
   * Expected: `my.list[0].name` and `MY_LIST_0_NAME`.
   */
  it('formats key path and env var name for an existing entry', () => {
    expect(copyText(entries, 'my:list:0:name', 'keyPath', new Set(), '_', 'spring')).toBe('my.list[0].name');
    expect(copyText(entries, 'my:list:0:name', 'envVarName', new Set(), '_', 'spring')).toBe('MY_LIST_0_NAME');
  });

  /**
   * Validates copy for a section path that has no entry of its own.
   * Expected: the same formatting applied to the given path.
   */
  it('formats key path and env var name for a path without an entry', () => {
    expect(copyText(entries, 'my:list:0', 'keyPath', new Set(), '_', 'spring')).toBe('my.list[0]');
    expect(copyText(entries, 'my:list:0', 'envVarName', new Set(), '_', 'spring')).toBe('MY_LIST_0');
  });
});

/** Validates that env export honors the key style. */
describe('toEnvLines with keyStyle', () => {
  /**
   * Validates env export in spring style.
   * Expected: `SPRING_DATASOURCE_URL=x`.
   */
  it('writes Spring env names', () => {
    expect(toEnvLines([entry('spring:datasource:url')], (e) => e.value, '_', 'spring')).toBe('SPRING_DATASOURCE_URL=x');
  });
});

/** Validates that a panel session copies keys in the style its provider's description asks for. */
describe('PanelSession with keyStyle', () => {
  /** Description carrying `keyStyle: 'spring'`. */
  const description: ProjectDescription = {
    profiles: ['p'], environments: ['e'], profileEnvironments: {},
    defaultSelection: { profile: 'p', environment: 'e' },
    mergeLabel: 'l', envVarSeparator: '_', watchGlobs: [], keyStyle: 'spring',
  };
  /** One layer with an indexed key, so the Spring and default key styles differ. */
  const layer: Layer = {
    id: 'l', label: 'l', kind: 'json', sensitive: false, filePath: '/l',
    entries: [{ key: 'my:list:0:name', value: 'v', location: { filePath: '/l', line: 0, column: 0 } }],
  };
  /** Stub provider returning the description and layer above. */
  const provider: ConfigProvider = {
    async describe() { return description; },
    async buildLayers(): Promise<LayerBuild> { return { layers: [layer], diagnostics: [], watchPaths: [] }; },
  } as unknown as ConfigProvider;
  /** The project the session opens. */
  const info: ProjectInfo = { id: 'a', name: 'a', dir: '/a', projectFile: '/a/x', kind: 'spring' };

  /**
   * Validates the session passes the description's keyStyle to copy and export.
   * Expected: dotted copy path and Spring env export line.
   */
  it('copies the dotted path and exports Spring env names', async () => {
    const s = new PanelSession(info, [info], { createProvider: () => provider, maskPatterns: () => [] });
    await s.render();
    expect(s.copy('my:list:0:name', 'keyPath')).toEqual({ kind: 'text', text: 'my.list[0].name' });
    expect(s.exportContent('env', false)).toBe('MY_LIST_0_NAME=v');
  });
});
