import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { readFileSync } from 'node:fs';
import { mergeLayers } from '../../src/engine/merge';
import { ConfigRsProvider, type ConfigRsProviderOptions } from '../../src/rust/configRsProvider';
import { findConfigRsProjects, ownsRustFileName, RUST_KIND } from '../../src/rust/projectDiscovery';
import { DEFAULT_CONFIG_RS_SETTINGS, readConfigRsSettings } from '../../src/rust/settings';
import type { ProjectInfo, Selection } from '../../src/provider';
import type { SettingsSource } from '../../src/settings';
import { memoryFs } from './support/memoryFs';

/** Crate directory of the in-memory fixture. */
const DIR = path.join('/c');

/** The in-memory copy of `test/fixtures/RustConfigApp`. */
const FIXTURE: Record<string, string> = {
  '/c/Cargo.toml': '[package]\nname = "svc"\n\n[dependencies]\nconfig = "0.14"\nserde = "1"\n',
  '/c/config/default.toml': 'debug = false\n\n[database]\nurl = "postgres://localhost/svc"\npool = 5\n\n[server]\nhosts = ["a", "b"]\n',
  '/c/config/production.yaml': 'database:\n  pool: 20\nserver:\n  hosts: [prod]\n',
  '/c/config/local.json': '{"debug": true}',
};

/** The crate of the fixture. */
const PROJECT: ProjectInfo = { id: path.join(DIR, 'Cargo.toml'), name: 'c', dir: DIR, projectFile: path.join(DIR, 'Cargo.toml'), kind: 'rust' };

/**
 * Builds a provider over the fixture.
 * @param options Options replacing the defaults.
 * @param files Files replacing or adding to the fixture.
 * @returns The provider.
 */
const make = (options: Partial<ConfigRsProviderOptions> = {}, files: Record<string, string> = {}) =>
  new ConfigRsProvider({ fs: memoryFs({ ...FIXTURE, ...files }), osEnv: {}, settings: { ...DEFAULT_CONFIG_RS_SETTINGS }, ...options });

/**
 * Builds and merges a selection.
 * @param provider The provider.
 * @param selection The run mode.
 * @returns The build and the merged entries by key.
 */
const build = async (provider: ConfigRsProvider, selection: Selection) => {
  const result = await provider.buildLayers(PROJECT, selection);
  return { build: result, byKey: new Map(mergeLayers(result.layers, []).map((e) => [e.key, e])) };
};

describe('config-rs discovery and settings', () => {
  /**
   * Validates that only crates depending on `config` are projects, in either Cargo.toml form. Expected:
   * the inline and table forms found; a crate without it and a vendored one skipped.
   */
  it('finds Cargo.toml files that depend on config', async () => {
    const fs = memoryFs({
      '/ws/a/Cargo.toml': FIXTURE['/c/Cargo.toml'],
      '/ws/b/Cargo.toml': '[package]\nname = "b"\n[dependencies.config]\nversion = "0.14"\n',
      '/ws/c/Cargo.toml': '[package]\nname = "c"\n[dependencies]\nconfigure = "1"\n',
      '/ws/target/x/Cargo.toml': FIXTURE['/c/Cargo.toml'],
    });
    const projects = await findConfigRsProjects(['/ws/a/Cargo.toml', '/ws/b/Cargo.toml', '/ws/c/Cargo.toml', '/ws/target/x/Cargo.toml'].map((p) => path.join(p)), fs);
    expect(projects.map((p) => [p.name, p.kind])).toEqual([['a', RUST_KIND], ['b', RUST_KIND]]);
    expect(ownsRustFileName('Cargo.toml')).toBe(true);
  });

  /**
   * Validates settings and their declarations. Expected: defaults, typed fallbacks, and each setting
   * declared in package.json with the same default and resource scope.
   */
  it('reads the config-rs settings and matches package.json', () => {
    const source = (values: Record<string, unknown>): SettingsSource => ({ get: <T>(key: string) => values[key] as T | undefined });
    expect(readConfigRsSettings(source({}))).toEqual(DEFAULT_CONFIG_RS_SETTINGS);
    expect(readConfigRsSettings(source({ 'rust.envPrefix': 'SVC', 'rust.configFiles': [1] }))).toEqual({ ...DEFAULT_CONFIG_RS_SETTINGS, envPrefix: 'SVC', configFiles: [] });
    const props = (JSON.parse(readFileSync(path.join(__dirname, '../../package.json'), 'utf8')) as {
      contributes: { configuration: { properties: Record<string, { default?: unknown; scope?: string }> } };
    }).contributes.configuration.properties;
    expect(props['effectiveConfig.rust.configFiles']).toMatchObject({ default: ['config/default', 'config/{env}', 'config/local'], scope: 'resource' });
    expect(props['effectiveConfig.rust.envPrefix']).toMatchObject({ default: 'APP', scope: 'resource' });
    expect(props['effectiveConfig.rust.envPrefixSeparator']).toMatchObject({ default: '', scope: 'resource' });
    expect(props['effectiveConfig.rust.envSeparator']).toMatchObject({ default: '__', scope: 'resource' });
    expect(props['effectiveConfig.rust.environmentVariables']).toMatchObject({ default: ['RUN_MODE', 'APP_ENV'], scope: 'resource' });
  });
});

describe('ConfigRsProvider', () => {
  /**
   * Validates the pickers. Expected: run modes from `config/*` other than `default` and `local`, plus
   * `development`; the OS RUN_MODE preselected, else `development`; the dotted key style.
   */
  it('describes run modes from the config folder', async () => {
    const d = await make().describe(PROJECT);
    expect(d.environments).toEqual(['development', 'production']);
    expect(d.defaultSelection).toEqual({ environment: 'development' });
    expect(d.keyStyle).toBe('dotted');
    expect(d.mergeLabel).toBe('Simulated — config-rs (config files in order, then Environment::with_prefix)');
    expect((await make({ osEnv: { RUN_MODE: 'production' } }).describe(PROJECT)).defaultSelection).toEqual({ environment: 'production' });
  });

  /**
   * Validates the hierarchical order across formats with list replacement. Expected: TOML default, YAML
   * run mode and JSON local layered in order; `server.hosts` replaced whole by production; `debug` from
   * local with the default in its chain.
   */
  it('layers default < run mode < local across formats, replacing lists', async () => {
    const { build: b, byKey } = await build(make(), { environment: 'production' });
    expect(b.layers.map((l) => l.label)).toEqual(['config/default.toml', 'config/production.yaml', 'config/local.json']);
    expect(byKey.get('database:pool')?.value).toBe('20');
    expect([...byKey.keys()].filter((k) => k.startsWith('server:hosts'))).toEqual(['server:hosts:0']);
    expect(byKey.get('debug')?.overridden.map((c) => c.layerLabel)).toEqual(['config/default.toml']);
    expect(byKey.get('database:url')?.winner.location).toEqual({ filePath: path.join(DIR, 'config', 'default.toml'), line: 3, column: 6 });
  });

  /**
   * Validates the environment source. Expected: `APP__DATABASE__URL` (prefix and separator matched
   * case-insensitively) overrides the file; variables without the prefix are ignored; with
   * `envSeparator` empty the rest stays one flat key.
   */
  it('maps APP__ variables onto keys', async () => {
    const env = { app__database__url: 'postgres://env/svc', OTHER: 'x', APP__NEW__KEY: '1' };
    const { byKey } = await build(make({ osEnv: env }), { environment: 'development' });
    expect(byKey.get('database:url')?.value).toBe('postgres://env/svc');
    expect(byKey.get('database:url')?.winner.layerLabel).toBe('Environment (APP__)');
    expect(byKey.get('new:key')?.value).toBe('1');
    expect(byKey.has('other')).toBe(false);
    const flat = await build(make({ osEnv: { APP_DB_HOST: 'h' }, settings: { ...DEFAULT_CONFIG_RS_SETTINGS, envSeparator: '' } }), { environment: 'development' });
    expect(flat.byKey.get('db_host')?.value).toBe('h');
  });

  /**
   * Validates file resolution problems. Expected: a missing file is an info; two formats of one name are
   * a warning naming both; a format this extension cannot read is an info.
   */
  /**
   * Validates the secret-file rule shared with Helm and the file layers of other languages. Expected:
   * a `configFiles` entry resolving to `config/secrets.toml` gives a sensitive layer whose values are
   * masked even when their keys match no mask pattern; the other files stay unmasked.
   */
  it('marks a config file whose path names secret as sensitive', async () => {
    const settings = { ...DEFAULT_CONFIG_RS_SETTINGS, configFiles: ['config/default', 'config/secrets'] };
    const { build: b, byKey } = await build(make({ settings }, { '/c/config/secrets.toml': 'api_url = "https://x"\n' }), { environment: 'development' });
    expect(b.layers.map((l) => [l.label, l.sensitive])).toEqual([['config/default.toml', false], ['config/secrets.toml', true]]);
    expect(byKey.get('api_url')?.sensitive).toBe(true);
  });

  it('reports missing, ambiguous and unreadable config files', async () => {
    const { build: b } = await build(make({}, { '/c/config/default.yaml': 'debug: true\n', '/c/config/local.ron': '()' }), { environment: 'staging' });
    expect(b.diagnostics.map((d) => [d.severity, d.message])).toEqual([
      ['warning', 'config/default has several formats (default.toml, default.yaml); config-rs reads one of them, assumed default.toml'],
      ['info', 'config/staging not found'],
    ]);
    const ronFs = memoryFs({ '/c/Cargo.toml': FIXTURE['/c/Cargo.toml'], '/c/config/default.toml': 'a = 1\n', '/c/config/local.ron': '()' });
    const ron = await build(make({ fs: ronFs }), { environment: 'development' });
    expect(ron.build.diagnostics).toContainEqual({ severity: 'info', message: 'config/local.ron is not read: only .toml, .json, .yaml and .yml files are' });
  });
});
