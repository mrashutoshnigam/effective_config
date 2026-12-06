import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { placeCustomLayers, withCustomLayers, type CustomLayerDeps } from '../../src/customLayers/customLayers';
import { mergeLayers } from '../../src/engine/merge';
import type { Layer } from '../../src/engine/types';
import type { ConfigProvider, LayerBuild, ProjectDescription, ProjectInfo } from '../../src/provider';
import { memoryFs } from './support/memoryFs';

/** Workspace folder of the in-memory fixture. */
const ROOT = path.join('/w');

/** Project folder of the in-memory fixture. */
const DIR = path.join(ROOT, 'src', 'Api');

/** The project the stub provider describes. */
const PROJECT: ProjectInfo = { id: path.join(DIR, 'Api.csproj'), name: 'Api', dir: DIR, projectFile: path.join(DIR, 'Api.csproj'), kind: 'dotnet' };

/**
 * Builds a layer for the stub provider.
 * @param id Layer id.
 * @param kind Layer kind.
 * @param entries Key and value pairs.
 * @returns The layer, not sensitive.
 */
const layer = (id: string, kind: string, entries: Record<string, string>): Layer => ({
  id, label: id, kind, sensitive: false, entries: Object.entries(entries).map(([key, value]) => ({ key, value })),
});

/** What the stub provider builds: two JSON files, then OS variables, then the command line. */
const BASE: LayerBuild = {
  layers: [
    layer('appsettings.json', 'json', { 'Db:Host': 'base', Mode: 'base' }),
    layer('appsettings.Development.json', 'json', { Mode: 'dev' }),
    layer('Environment (OS)', 'envOs', { Mode: 'os' }),
    layer('Command line', 'commandLine', { Port: '1' }),
  ],
  diagnostics: [{ severity: 'info', message: 'from the provider' }],
  watchPaths: [path.join(DIR, 'appsettings.json')],
};

/** The stub provider's description. */
const DESCRIPTION: ProjectDescription = {
  profiles: [], environments: ['Development'], profileEnvironments: {}, defaultSelection: { environment: 'Development' },
  mergeLabel: 'stub', envVarSeparator: '__', watchGlobs: [],
};

/** A provider returning {@link BASE} and {@link DESCRIPTION}, each call a fresh copy. */
const STUB: ConfigProvider = {
  describe: async () => structuredClone(DESCRIPTION),
  buildLayers: async () => structuredClone(BASE),
};

/** Files of the in-memory fixture, by absolute path written with `/`. */
const FILES: Record<string, string> = {
  '/w/src/Api/config/local.yaml': 'Db:\n  Host: from-yaml\n---\nMode: yaml-doc2\n',
  '/w/src/Api/config/local.Development.json': '{ "Mode": "dev-json", "List": [1, 2] }',
  '/w/src/Api/config/secrets.json': '{ "Plain": "hidden" }',
  '/w/src/Api/.env.custom': 'Db__Host=from-dotenv\n',
  '/w/src/Api/app.properties': 'db.host=from-properties\nservers[1]=b\n',
  '/w/src/Api/broken.json': '{ "a": ',
  '/shared/common.json': '{ "Shared": "yes" }',
};

/**
 * Builds the decorated stub provider.
 * @param setting The raw `effectiveConfig.layers.custom` value.
 * @param overrides Dependencies replacing the defaults.
 * @returns The decorated provider.
 */
const make = (setting: unknown, overrides: Partial<CustomLayerDeps> = {}) =>
  withCustomLayers(STUB, { fs: memoryFs(FILES), setting: () => setting, workspaceFolder: () => ROOT, ...overrides });

/**
 * Builds the layers of the decorated stub for the Development environment.
 * @param setting The raw setting value.
 * @param overrides Dependencies replacing the defaults.
 * @returns The build and the merged entries by key.
 */
const build = async (setting: unknown, overrides: Partial<CustomLayerDeps> = {}) => {
  const result = await make(setting, overrides).buildLayers(PROJECT, { environment: 'Development' });
  return { build: result, byKey: new Map(mergeLayers(result.layers, []).map((e) => [e.key, e])) };
};

describe('withCustomLayers', () => {
  /**
   * Validates that an empty setting changes nothing. Expected: `describe` and `buildLayers` return what
   * the inner provider returns.
   */
  it('passes the inner provider through when no custom layers are set', async () => {
    expect(await make(undefined).describe(PROJECT)).toEqual(DESCRIPTION);
    expect((await build([])).build).toEqual(BASE);
  });

  /**
   * Validates the issue's acceptance case: `config/local.yaml` added to a .NET project. Expected: a
   * `custom` layer labelled with the project-relative path, on top by default; its value wins over the
   * JSON files with a location in the YAML file for click-through; both YAML documents are read; the
   * file is watched.
   */
  it('adds config/local.yaml on top with provenance', async () => {
    const { build: b, byKey } = await build([{ path: 'config/local.yaml' }]);
    const custom = b.layers.at(-1)!;
    expect([custom.id, custom.label, custom.kind, custom.sensitive, custom.filePath]).toEqual([
      'custom:0', 'config/local.yaml', 'custom', false, path.join(DIR, 'config', 'local.yaml'),
    ]);
    const host = byKey.get('Db:Host')!;
    expect(host.value).toBe('from-yaml');
    expect(host.winner.location).toEqual({ filePath: path.join(DIR, 'config', 'local.yaml'), line: 1, column: 8 });
    expect(host.overridden.map((c) => c.layerId)).toEqual(['appsettings.json']);
    expect(byKey.get('Mode')?.value).toBe('yaml-doc2');
    expect(b.watchPaths).toEqual([path.join(DIR, 'appsettings.json'), path.join(DIR, 'config', 'local.yaml')]);
    expect(b.diagnostics).toEqual(BASE.diagnostics);
  });

  /**
   * Validates the dotenv and properties readers. Expected: dotenv names split on the project's
   * `envVarSeparator` (`Db__Host` is `Db:Host`); properties names split on `.` with `[n]` as an index
   * segment (`servers[1]` is `servers:1`); each value is located in its file.
   */
  it('reads dotenv and properties files into configuration keys', async () => {
    const dotenv = await build([{ path: '.env.custom' }]);
    expect(dotenv.byKey.get('Db:Host')?.value).toBe('from-dotenv');
    expect(dotenv.byKey.get('Db:Host')?.winner.location?.filePath).toBe(path.join(DIR, '.env.custom'));
    const props = await build([{ path: 'app.properties' }]);
    expect(props.byKey.get('Db:Host')?.value).toBe('from-properties');
    expect(props.byKey.get('servers:1')?.value).toBe('b');
  });

  /**
   * Validates every priority form and tie order. Expected: `lowest` goes first; `after:json` goes after
   * the last JSON layer; `before:envOs` before the OS layer; `highest` last. The `after:json` and
   * `before:envOs` entries share one slot and keep the setting's order (the later one higher). `Mode`
   * shows the whole chain: the JSON files, the `{env}` JSON file, the OS layer, then the YAML winner.
   */
  it('places layers by priority and keeps the setting order on ties', async () => {
    const { build: b, byKey } = await build([
      { path: 'config/local.yaml', priority: 'highest' },
      { path: 'config/local.{env}.json', priority: 'after:json', kind: 'first' },
      { path: '.env.custom', priority: 'lowest' },
      { path: 'app.properties', priority: 'before:envOs', kind: 'second' },
    ]);
    expect(b.layers.map((l) => l.id)).toEqual([
      'custom:2', 'appsettings.json', 'appsettings.Development.json', 'custom:1', 'custom:3', 'Environment (OS)', 'Command line', 'custom:0',
    ]);
    expect(byKey.get('Mode')?.overridden.map((c) => c.layerId)).toEqual(['appsettings.json', 'appsettings.Development.json', 'custom:1', 'Environment (OS)']);
    expect(b.diagnostics).toEqual(BASE.diagnostics);
  });

  /**
   * Validates an anchor no provider layer has. Expected: the layer goes on top and an info says so,
   * naming the entry, the kind and the file.
   */
  it('puts a layer with a missing anchor on top with an info', async () => {
    const { build: b } = await build([{ path: 'config/local.yaml', priority: 'after:userSecrets' }]);
    expect(b.layers.at(-1)?.id).toBe('custom:0');
    expect(b.diagnostics).toContainEqual({
      severity: 'info',
      message: "effectiveConfig.layers.custom[0]: no 'userSecrets' layer to place config/local.yaml after; it is placed highest",
    });
  });

  /**
   * Validates sensitivity. Expected: a path naming `secret` masks the whole layer by default; an
   * explicit `sensitive: false` wins over that rule; `sensitive: true` masks any file.
   */
  it('masks secret-named files unless sensitive is set', async () => {
    expect((await build([{ path: 'config/secrets.json' }])).byKey.get('Plain')?.sensitive).toBe(true);
    expect((await build([{ path: 'config/secrets.json', sensitive: false }])).byKey.get('Plain')?.sensitive).toBe(false);
    expect((await build([{ path: 'config/local.yaml', sensitive: true }])).byKey.get('Db:Host')?.sensitive).toBe(true);
  });

  /**
   * Validates missing files, `{env}` and parse errors. Expected: `{env}` is replaced by the selected
   * environment; a missing file adds no layer, gives an info and is still watched; a JSON syntax error
   * passes the parser's diagnostic through and adds no entries.
   */
  it('reports missing and unreadable files and watches them', async () => {
    const { build: b } = await build([{ path: 'config/missing.{env}.yaml' }, { path: 'broken.json' }]);
    expect(b.layers.map((l) => l.id)).toEqual([...BASE.layers.map((l) => l.id), 'custom:1']);
    expect(b.layers.at(-1)?.entries).toEqual([]);
    expect(b.watchPaths).toContain(path.join(DIR, 'config', 'missing.Development.yaml'));
    expect(b.diagnostics).toContainEqual({ severity: 'info', message: 'effectiveConfig.layers.custom[0]: config/missing.Development.yaml not found' });
    expect(b.diagnostics.filter((d) => d.severity === 'error' && d.location?.filePath === path.join(DIR, 'broken.json'))).toHaveLength(1);
  });

  /**
   * Validates files outside the workspace folder. Expected: an absolute path is read, labelled with the
   * path relative to the project, and an info names it as outside the workspace.
   */
  it('reads files outside the workspace with an info', async () => {
    const shared = path.join('/shared', 'common.json');
    const { build: b, byKey } = await build([{ path: shared }]);
    const label = path.relative(DIR, shared).replace(/\\/g, '/');
    expect(byKey.get('Shared')?.winner.layerLabel).toBe(label);
    expect(b.diagnostics).toContainEqual({ severity: 'info', message: `effectiveConfig.layers.custom[0]: ${label} is outside the workspace folder` });
  });

  /**
   * Validates the `projects` filter. Expected: an entry whose globs miss the project folder (relative
   * to the workspace folder, `src/Api`) adds nothing and says nothing; a matching entry is read.
   */
  it('applies entries only to the projects they name', async () => {
    const skipped = await build([{ path: 'config/local.yaml', projects: ['tools/*'] }]);
    expect(skipped.build).toEqual(BASE);
    const matched = await build([{ path: 'config/local.yaml', projects: ['src/*'] }]);
    expect(matched.build.layers.at(-1)?.id).toBe('custom:0');
    const noFolder = await build([{ path: 'config/local.yaml', projects: ['src/*'] }], { workspaceFolder: () => undefined });
    expect(noFolder.build).toEqual(BASE);
  });

  /**
   * Validates that invalid entries reach the panel. Expected: the warning of a bad entry is added to the
   * provider's diagnostics and the valid entries still load.
   */
  it('reports invalid entries and keeps the valid ones', async () => {
    const { build: b } = await build([{ path: 'x.toml' }, { path: 'config/local.yaml' }]);
    expect(b.layers.at(-1)?.id).toBe('custom:1');
    expect(b.diagnostics).toContainEqual({
      severity: 'warning',
      message: 'effectiveConfig.layers.custom[0]: format cannot be inferred from the file name; set format to json, yaml, dotenv or properties; skipped',
    });
  });
});

describe('placeCustomLayers', () => {
  /**
   * Validates anchors against kinds case-insensitively and that anchors only see provider layers.
   * Expected: `after:JSON` finds the `json` layers; a custom kind is not an anchor for another custom
   * entry, which then goes on top with an info.
   */
  it('anchors on provider kinds only, ignoring case', () => {
    const base = [layer('j', 'json', {}), layer('o', 'envOs', {})];
    const custom = (id: string, kind: string): Layer => layer(id, kind, {});
    const placed = placeCustomLayers(base, [
      { index: 0, label: 'a', layer: custom('custom:0', 'mine'), priority: { position: 'after', kind: 'JSON' } },
      { index: 1, label: 'b', layer: custom('custom:1', 'custom'), priority: { position: 'after', kind: 'mine' } },
    ]);
    expect(placed.layers.map((l) => l.id)).toEqual(['j', 'custom:0', 'o', 'custom:1']);
    expect(placed.diagnostics).toEqual([
      { severity: 'info', message: "effectiveConfig.layers.custom[1]: no 'mine' layer to place b after; it is placed highest" },
    ]);
  });
});
