import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { readFileSync } from 'node:fs';
import { mergeLayers } from '../../src/engine/merge';
import { parseFlagArgs } from '../../src/go/flags';
import { parseGoLaunchConfigs } from '../../src/go/launchJson';
import { findViperProjects, GO_KIND, NO_OVERLAY, ownsGoFileName } from '../../src/go/projectDiscovery';
import { DEFAULT_VIPER_SETTINGS, readViperSettings } from '../../src/go/settings';
import { ViperProvider, type ViperProviderOptions } from '../../src/go/viperProvider';
import type { ProjectInfo, Selection } from '../../src/provider';
import type { SettingsSource } from '../../src/settings';
import { memoryFs } from './support/memoryFs';

/** Project directory of the in-memory fixture. */
const DIR = path.join('/g');

/** The in-memory copy of `test/fixtures/GoViperApp`. */
const FIXTURE: Record<string, string> = {
  '/g/go.mod': 'module example.com/api\n\ngo 1.22\n\nrequire github.com/spf13/viper v1.19.0\n',
  '/g/config/config.yaml': 'server:\n  port: 8080\n  host: localhost\nlog:\n  level: info\ntags: [a, b]\ndb:\n  password: s3cret\n',
  '/g/config/config.prod.yaml': 'server:\n  host: api.example.com\ntags: [prod]\n',
  '/g/.vscode/launch.json': JSON.stringify({
    configurations: [
      { name: 'Launch API', type: 'go', request: 'launch', env: { LOG_LEVEL: 'debug' }, args: ['--server.port=9090', '-verbose'] },
      { name: 'Python thing', type: 'debugpy', request: 'launch' },
    ],
  }),
};

/** The Go project of the fixture. */
const PROJECT: ProjectInfo = { id: path.join(DIR, 'go.mod'), name: 'g', dir: DIR, projectFile: path.join(DIR, 'go.mod'), kind: 'go' };

/**
 * Builds a provider over the fixture.
 * @param options Options replacing the defaults.
 * @param files Files replacing or adding to the fixture.
 * @returns The provider.
 */
const make = (options: Partial<ViperProviderOptions> = {}, files: Record<string, string> = {}) =>
  new ViperProvider({ fs: memoryFs({ ...FIXTURE, ...files }), osEnv: {}, settings: { ...DEFAULT_VIPER_SETTINGS }, workspaceRoot: DIR, ...options });

/**
 * Builds and merges a selection.
 * @param provider The provider.
 * @param selection Launch profile and overlay.
 * @returns The build and the merged entries by key.
 */
const build = async (provider: ViperProvider, selection: Selection) => {
  const result = await provider.buildLayers(PROJECT, selection);
  return { build: result, byKey: new Map(mergeLayers(result.layers, ['*password*']).map((e) => [e.key, e])) };
};

describe('parseFlagArgs', () => {
  /**
   * Validates pflag and Go flag forms. Expected: `--a=1`, `-b=2`, `--c 3` and a bare `--d` (true) read;
   * positional arguments skipped; nothing read after `--`.
   */
  it('reads --name=value, -name=value, --name value and bare flags', () => {
    expect(parseFlagArgs(['--a=1', '-b=2', 'pos', '--c', '3', '--d', '--', '--e=5'])).toEqual([
      { name: 'a', value: '1' }, { name: 'b', value: '2' }, { name: 'c', value: '3' }, { name: 'd', value: 'true' },
    ]);
  });

  /**
   * Validates that negative numbers after a flag are its value, as Go's flag syntax allows `-flag x` for
   * non-boolean flags. Expected: `--timeout -1`, `--ratio -0.5` and `--wait -1.5s` take the negative
   * tokens as values instead of reading them as flags named `1`, `0.5` and `1.5s`; a following `-v` is
   * still a bare flag.
   */
  it('keeps negative numbers after a flag as its value', () => {
    expect(parseFlagArgs(['--timeout', '-1', '--ratio', '-0.5', '--wait', '-1.5s', '--offset', '-.5', '-v'])).toEqual([
      { name: 'timeout', value: '-1' }, { name: 'ratio', value: '-0.5' }, { name: 'wait', value: '-1.5s' },
      { name: 'offset', value: '-.5' }, { name: 'v', value: 'true' },
    ]);
  });
});

describe('parseGoLaunchConfigs', () => {
  /**
   * Validates that only Go configurations are read. Expected: one profile with its env, args and a
   * resolved envFile; the Python configuration ignored.
   */
  it('reads go configurations with env, envFile and args', () => {
    const text = JSON.stringify({ configurations: [{ name: 'A', type: 'go', env: { X: 1 }, envFile: '${workspaceFolder}/.env', args: ['--p=1', 2] }, { name: 'B', type: 'node' }] });
    const { configs, diagnostics } = parseGoLaunchConfigs(text, '/g/.vscode/launch.json', DIR);
    expect(diagnostics).toEqual([]);
    expect(configs).toEqual([{ name: 'A', env: { X: '1' }, envFile: path.join(DIR, '.env'), args: ['--p=1', '2'] }]);
  });
});

describe('Viper discovery and settings', () => {
  /**
   * Validates that only modules requiring Viper are projects. Expected: the Viper module found, a plain
   * module and a vendored one skipped.
   */
  it('finds go.mod files that require spf13/viper', async () => {
    const fs = memoryFs({
      '/ws/api/go.mod': FIXTURE['/g/go.mod'],
      '/ws/cli/go.mod': 'module example.com/cli\n',
      '/ws/api/vendor/x/go.mod': FIXTURE['/g/go.mod'],
    });
    const projects = await findViperProjects(['/ws/api/go.mod', '/ws/cli/go.mod', '/ws/api/vendor/x/go.mod'].map((p) => path.join(p)), fs);
    expect(projects.map((p) => [p.name, p.kind])).toEqual([['api', GO_KIND]]);
    expect(ownsGoFileName('go.mod')).toBe(true);
  });

  /**
   * Validates settings and their manifest declarations. Expected: defaults when unset or invalid, values
   * kept otherwise, and every setting declared with the same default and resource scope.
   */
  it('reads the Viper settings and matches package.json', () => {
    const source = (values: Record<string, unknown>): SettingsSource => ({ get: <T>(key: string) => values[key] as T | undefined });
    expect(readViperSettings(source({}))).toEqual(DEFAULT_VIPER_SETTINGS);
    expect(readViperSettings(source({ 'go.viper.configName': 'app', 'go.viper.configPaths': ['etc', 3], 'go.viper.envPrefix': 'API', 'go.viper.envKeyReplacer': 5 })))
      .toEqual({ ...DEFAULT_VIPER_SETTINGS, configName: 'app', configPaths: ['etc'], envPrefix: 'API' });
    const manifest = JSON.parse(readFileSync(path.join(__dirname, '../../package.json'), 'utf8')) as {
      contributes: { configuration: { properties: Record<string, { default?: unknown; scope?: string }> } };
    };
    const props = manifest.contributes.configuration.properties;
    expect(props['effectiveConfig.go.viper.configName']).toMatchObject({ default: 'config', scope: 'resource' });
    expect(props['effectiveConfig.go.viper.configPaths']).toMatchObject({ default: ['.', 'config'], scope: 'resource' });
    expect(props['effectiveConfig.go.viper.envPrefix']).toMatchObject({ default: '', scope: 'resource' });
    expect(props['effectiveConfig.go.viper.envKeyReplacer']).toMatchObject({ default: '_', scope: 'resource' });
  });
});

describe('ViperProvider', () => {
  /**
   * Validates the pickers. Expected: Go launch configurations as profiles (first preselected), overlays
   * `(none)` then `prod`, each profile keeping `(none)`, and the dotted key style.
   */
  it('describes launch profiles and overlays', async () => {
    const d = await make().describe(PROJECT);
    expect(d.profiles).toEqual(['Launch API']);
    expect(d.environments).toEqual([NO_OVERLAY, 'prod']);
    expect(d.defaultSelection).toEqual({ profile: 'Launch API', environment: NO_OVERLAY });
    expect(d.profileEnvironments).toEqual({ 'Launch API': NO_OVERLAY });
    expect(d.keyStyle).toBe('dotted');
    expect(d.mergeLabel).toBe('Simulated — Viper (config file < overlay < AutomaticEnv < flags)');
  });

  /**
   * Validates the config file alone. Expected: `config/config.yaml` found through the second search path,
   * values located there, and no other layer without a profile or environment variables.
   */
  it('reads the config file Viper finds', async () => {
    const { build: b, byKey } = await build(make(), { environment: NO_OVERLAY });
    expect(b.layers.map((l) => l.label)).toEqual(['config/config.yaml']);
    expect(byKey.get('server:port')?.winner.location?.filePath).toBe(path.join(DIR, 'config', 'config.yaml'));
    expect(b.diagnostics).toEqual([]);
  });

  /**
   * Validates the full order with list replacement. Expected: the overlay replaces `tags` whole and
   * overrides `server.host`; `SERVER_PORT` from the OS (AutomaticEnv with `.` → `_`) is overridden by
   * the profile's `--server.port` flag; `LOG_LEVEL` from the profile env; a variable naming no config
   * key is ignored; an empty variable is ignored, as AllowEmptyEnv is off.
   */
  it('layers config < overlay < env < flags, replacing lists', async () => {
    const provider = make({ osEnv: { SERVER_PORT: '7000', UNRELATED: 'x', SERVER_HOST: '' } });
    const { build: b, byKey } = await build(provider, { profile: 'Launch API', environment: 'prod' });
    expect(b.layers.map((l) => l.label)).toEqual(['config/config.yaml', 'config/config.prod.yaml', 'Environment (OS)', 'launch.json env', 'Flags (launch.json args)']);
    expect([...byKey.keys()].filter((k) => k.startsWith('tags'))).toEqual(['tags:0']);
    expect(byKey.get('server:host')?.value).toBe('api.example.com');
    const port = byKey.get('server:port')!;
    expect(port.value).toBe('9090');
    expect(port.overridden.map((c) => c.layerLabel)).toEqual(['config/config.yaml', 'Environment (OS)']);
    expect(byKey.get('log:level')?.value).toBe('debug');
    expect(byKey.get('verbose')?.value).toBe('true');
    expect(byKey.has('unrelated')).toBe(false);
    expect(byKey.get('db:password')?.sensitive).toBe(true);
  });

  /**
   * Validates a launch `envFile`. Expected: it is its own layer between the OS and `env`, located in the file; a
   * later line wins over an earlier one; `env` wins over the file, and an empty `env` variable hides the file's,
   * so the config value applies, as AllowEmptyEnv is off.
   */
  it('layers a launch envFile between the OS variables and env', async () => {
    const launch = { name: 'A', type: 'go', envFile: '${workspaceFolder}/dev.env', env: { SERVER_PORT: '2', SERVER_HOST: '' } };
    const files = {
      '/g/.vscode/launch.json': JSON.stringify({ configurations: [launch] }),
      '/g/dev.env': 'LOG_LEVEL=first\nLOG_LEVEL=file\nSERVER_PORT=1\nSERVER_HOST=file-host\n',
    };
    const { build: b, byKey } = await build(make({ osEnv: { LOG_LEVEL: 'os' } }, files), { profile: 'A', environment: NO_OVERLAY });
    expect(b.layers.map((l) => [l.label, l.kind])).toEqual([
      ['config/config.yaml', 'viperConfig'], ['Environment (OS)', 'envOs'], ['Env file (launch.json: A)', 'envFile'], ['launch.json env', 'envProfile'],
    ]);
    expect(byKey.get('log:level')).toMatchObject({ value: 'file', winner: { location: { filePath: path.join(DIR, 'dev.env'), line: 1 } } });
    expect(byKey.get('server:port')?.value).toBe('2');
    expect(byKey.get('server:port')?.overridden.map((c) => c.value)).toEqual(['8080', '1']);
    expect(byKey.get('server:host')?.value).toBe('localhost');
  });

  /**
   * Validates the env prefix and replacer settings. Expected: with prefix `API` the variable is
   * `API_SERVER_PORT`; with replacer `__` it is `SERVER__PORT`.
   */
  it('maps keys to variables with the prefix and replacer', async () => {
    const prefixed = await build(make({ osEnv: { API_SERVER_PORT: '1', SERVER_PORT: '2' }, settings: { ...DEFAULT_VIPER_SETTINGS, envPrefix: 'api' } }), { environment: NO_OVERLAY });
    expect(prefixed.byKey.get('server:port')?.value).toBe('1');
    const replaced = await build(make({ osEnv: { SERVER__PORT: '3' }, settings: { ...DEFAULT_VIPER_SETTINGS, envKeyReplacer: '__' } }), { environment: NO_OVERLAY });
    expect(replaced.byKey.get('server:port')?.value).toBe('3');
  });

  /**
   * Validates the search rules. Expected: a format Viper reads but this extension does not (`.hcl`)
   * found first gives an info and no config layer; no config file at all gives an info; a missing
   * overlay file is an error.
   */
  it('reports unsupported, missing config files and missing overlays', async () => {
    const hcl = await build(make({}, { '/g/config.hcl': 'a = 1' }), { environment: NO_OVERLAY });
    expect(hcl.build.diagnostics).toEqual([{ severity: 'info', message: 'Viper reads config.hcl first; .hcl files are not read here' }]);
    const none = await build(make({ settings: { ...DEFAULT_VIPER_SETTINGS, configName: 'app' } }), { environment: NO_OVERLAY });
    expect(none.build.diagnostics).toEqual([{ severity: 'info', message: 'no config file app.{json,toml,yaml,yml} in ., config' }]);
    const missing = await build(make(), { environment: 'staging' });
    expect(missing.build.diagnostics).toContainEqual({ severity: 'error', message: 'overlay config.staging.{json,toml,yaml,yml} not found next to config/config.yaml' });
  });
});
