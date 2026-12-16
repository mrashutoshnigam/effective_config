import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { EXPORT_FORMATS } from '../../src/engine/export';
import { DEFAULT_SETTINGS, MAX_DEBOUNCE_MS, maskPatternsFor, pythonMarkerGlob, readSettings, type SettingsSource } from '../../src/settings';
import { PYTHON_MARKERS } from '../../src/python/projectDiscovery';

/** Builds a settings source over a plain key → value map (keys relative to the `effectiveConfig` section). */
function source(values: Record<string, unknown>): SettingsSource {
  return { get: <T>(key: string) => values[key] as T | undefined };
}

describe('readSettings', () => {
  it('returns the defaults when nothing is configured', () => {
    expect(readSettings(source({}))).toEqual(DEFAULT_SETTINGS);
  });

  it('reads every configured value into its place', () => {
    const s = readSettings(source({
      maskPatterns: ['*pw*'],
      'osEnv.mode': 'all',
      'osEnv.include': ['A*'],
      'osEnv.exclude': ['B*'],
      unmaskPatterns: ['Api:Key'],
      maskPatternsByEcosystem: { python: ['*DSN*', 5], bad: 'x' },
      maskValueShapes: ['jwt', 'nonsense', 'highEntropy'],
      'dotnet.jsonLayers': ['a.json'],
      'python.envFiles': ['.env'],
      'python.fileOverridesOs': true,
      'python.envPrefixes': ['APP_'],
      'python.nestedDelimiter': '.',
      'python.environmentVariables': ['MODE'],
    }));
    expect(s).toEqual({
      maskPatterns: ['*pw*'],
      osEnv: { mode: 'all', include: ['A*'], exclude: ['B*'] },
      unmaskPatterns: ['Api:Key'],
      maskPatternsByEcosystem: { python: ['*DSN*'] },
      maskValueShapes: ['jwt', 'highEntropy'],
      discovery: { ignoredFolders: [], include: [] },
      defaultEnvironment: '',
      defaultEnvironmentByProject: {},
      dotnet: { jsonLayers: ['a.json'] },
      python: { envFiles: ['.env'], fileOverridesOs: true, envPrefixes: ['APP_'], nestedDelimiter: '.', environmentVariables: ['MODE'] },
      export: { defaultFormat: 'json' },
      refresh: { debounceMs: 200 },
      watch: { extraGlobs: [] },
      diagnostics: [],
    });
  });

  /** Validates that the export, refresh and watch settings are read into their place without a warning. */
  it('reads the export, refresh and watch settings', () => {
    const s = readSettings(source({ 'export.defaultFormat': 'flat', 'refresh.debounceMs': 500, 'watch.extraGlobs': ['config/**/*.ini', '.tool-versions'] }));
    expect(s.export.defaultFormat).toBe('flat');
    expect(s.refresh.debounceMs).toBe(500);
    expect(s.watch.extraGlobs).toEqual(['config/**/*.ini', '.tool-versions']);
    expect(s.diagnostics).toEqual([]);
  });

  /** Validates that both ends of the allowed delay range are accepted as they are. */
  it.each([0, MAX_DEBOUNCE_MS])('accepts the delay limit %d', (ms) => {
    const s = readSettings(source({ 'refresh.debounceMs': ms }));
    expect(s.refresh.debounceMs).toBe(ms);
    expect(s.diagnostics).toEqual([]);
  });

  /** Validates that an unusable value gives the default plus exactly one warning naming the setting. */
  it.each([
    ['export.defaultFormat', 'xml'],
    ['export.defaultFormat', 1],
    ['export.defaultFormat', null],
    ['refresh.debounceMs', -1],
    ['refresh.debounceMs', 1.5],
    ['refresh.debounceMs', MAX_DEBOUNCE_MS + 1],
    ['refresh.debounceMs', NaN],
    ['refresh.debounceMs', '200'],
    ['watch.extraGlobs', 'a.ini'],
    ['watch.extraGlobs', { a: 1 }],
  ])('falls back to the default with a warning for %s = %j', (key, value) => {
    const { diagnostics, ...rest } = readSettings(source({ [key]: value }));
    const { diagnostics: _none, ...defaults } = DEFAULT_SETTINGS;
    expect(rest).toEqual(defaults);
    expect(diagnostics).toEqual([{ severity: 'warning', message: expect.stringContaining(`effectiveConfig.${key}`) }]);
  });

  /** Validates that globs VS Code can never match are dropped with one warning each, and the good ones are kept. */
  it('drops only the invalid extra globs, one warning each', () => {
    const bad = ['', '  ', 5, '/etc/app.ini', 'C:/app.ini', 'conf\\a.ini', '../shared/*.ini', 'a/../b', './a.ini', '{../a,b}'];
    const s = readSettings(source({ 'watch.extraGlobs': ['a.ini', ...bad, '..data/*.ini', '**/*.conf'] }));
    expect(s.watch.extraGlobs).toEqual(['a.ini', '..data/*.ini', '**/*.conf']);
    expect(s.diagnostics.map((d) => d.message.match(/extraGlobs\[(\d+)\]/)?.[1])).toEqual(bad.map((_, i) => String(i + 1)));
  });

  /** Validates the discovery and default-environment settings are read into their place and bad values are dropped. */
  it('reads the discovery and default environment settings', () => {
    const s = readSettings(source({
      'discovery.ignoredFolders': ['dist', 'out'],
      'discovery.include': ['services/*'],
      defaultEnvironment: 'Staging',
      defaultEnvironmentByProject: { api: 'Production', bad: 3 },
    }));
    expect(s.discovery).toEqual({ ignoredFolders: ['dist', 'out'], include: ['services/*'] });
    expect(s.defaultEnvironment).toBe('Staging');
    expect(s.defaultEnvironmentByProject).toEqual({ api: 'Production' });
  });

  it('keeps an explicitly empty list — an empty list is a valid choice, not a missing value', () => {
    expect(readSettings(source({ 'python.envPrefixes': [], maskPatterns: [] })).maskPatterns).toEqual([]);
  });

  it('falls back to the default when a value has the wrong type', () => {
    const s = readSettings(source({ maskPatterns: 'oops', 'python.fileOverridesOs': 'yes', 'python.nestedDelimiter': 3, 'dotnet.jsonLayers': [1, 2], 'osEnv.mode': 'bogus', 'osEnv.include': [3] }));
    expect(s).toEqual(DEFAULT_SETTINGS);
  });

  it('does not share default arrays with the caller — mutating a result leaves the defaults intact', () => {
    readSettings(source({})).maskPatterns.push('x');
    expect(readSettings(source({})).maskPatterns).toEqual(DEFAULT_SETTINGS.maskPatterns);
    expect(DEFAULT_SETTINGS.maskPatterns).not.toContain('x');
  });
});

describe('package.json contribution defaults', () => {
  const manifest = JSON.parse(readFileSync(path.join(__dirname, '../../package.json'), 'utf8')) as {
    contributes: { configuration: { properties: Record<string, { default: unknown; enum?: unknown; minimum?: number; maximum?: number; scope?: string }> } };
  };
  const declared = (key: string): unknown => manifest.contributes.configuration.properties[`effectiveConfig.${key}`]?.default;

  it('matches the defaults in code — one source of truth, no drift', () => {
    expect(declared('maskPatterns')).toEqual(DEFAULT_SETTINGS.maskPatterns);
    expect(declared('osEnv.mode')).toEqual(DEFAULT_SETTINGS.osEnv.mode);
    expect(declared('osEnv.include')).toEqual(DEFAULT_SETTINGS.osEnv.include);
    expect(declared('osEnv.exclude')).toEqual(DEFAULT_SETTINGS.osEnv.exclude);
    expect(declared('unmaskPatterns')).toEqual(DEFAULT_SETTINGS.unmaskPatterns);
    expect(declared('maskPatternsByEcosystem')).toEqual(DEFAULT_SETTINGS.maskPatternsByEcosystem);
    expect(declared('maskValueShapes')).toEqual(DEFAULT_SETTINGS.maskValueShapes);
    expect(declared('discovery.ignoredFolders')).toEqual(DEFAULT_SETTINGS.discovery.ignoredFolders);
    expect(declared('discovery.include')).toEqual(DEFAULT_SETTINGS.discovery.include);
    expect(declared('defaultEnvironment')).toEqual(DEFAULT_SETTINGS.defaultEnvironment);
    expect(declared('defaultEnvironmentByProject')).toEqual(DEFAULT_SETTINGS.defaultEnvironmentByProject);
    expect(declared('dotnet.jsonLayers')).toEqual(DEFAULT_SETTINGS.dotnet.jsonLayers);
    expect(declared('python.envFiles')).toEqual(DEFAULT_SETTINGS.python.envFiles);
    expect(declared('python.fileOverridesOs')).toEqual(DEFAULT_SETTINGS.python.fileOverridesOs);
    expect(declared('python.envPrefixes')).toEqual(DEFAULT_SETTINGS.python.envPrefixes);
    expect(declared('python.nestedDelimiter')).toEqual(DEFAULT_SETTINGS.python.nestedDelimiter);
    expect(declared('python.environmentVariables')).toEqual(DEFAULT_SETTINGS.python.environmentVariables);
    expect(declared('export.defaultFormat')).toEqual(DEFAULT_SETTINGS.export.defaultFormat);
    expect(declared('refresh.debounceMs')).toEqual(DEFAULT_SETTINGS.refresh.debounceMs);
    expect(declared('watch.extraGlobs')).toEqual(DEFAULT_SETTINGS.watch.extraGlobs);
  });

  /** Validates that the settings editor accepts exactly the formats and delays the code accepts. */
  it('declares the limits the code enforces', () => {
    const properties = manifest.contributes.configuration.properties;
    expect(properties['effectiveConfig.export.defaultFormat'].enum).toEqual([...EXPORT_FORMATS]);
    expect(properties['effectiveConfig.refresh.debounceMs']).toMatchObject({ type: 'integer', minimum: 0, maximum: MAX_DEBOUNCE_MS });
    expect(properties['effectiveConfig.watch.extraGlobs'].scope).toBe('resource');
  });

  it('declares every setting the code reads', () => {
    const keys = Object.keys(manifest.contributes.configuration.properties).sort();
    expect(keys).toEqual([
      'effectiveConfig.compose.files',
      'effectiveConfig.defaultEnvironment',
      'effectiveConfig.defaultEnvironmentByProject',
      'effectiveConfig.discovery.ignoredFolders',
      'effectiveConfig.discovery.include',
      'effectiveConfig.dotnet.hostEnvVars',
      'effectiveConfig.dotnet.jsonLayers',
      'effectiveConfig.dotnet.switchMappings',
      'effectiveConfig.dotnet.userSecrets',
      'effectiveConfig.go.viper.configName',
      'effectiveConfig.go.viper.configPaths',
      'effectiveConfig.go.viper.envKeyReplacer',
      'effectiveConfig.go.viper.envPrefix',
      'effectiveConfig.helm.set',
      'effectiveConfig.helm.valueFiles',
      'effectiveConfig.layers.custom',
      'effectiveConfig.maskPatterns',
      'effectiveConfig.maskPatternsByEcosystem',
      'effectiveConfig.maskValueShapes',
      'effectiveConfig.node.framework',
      'effectiveConfig.osEnv.exclude',
      'effectiveConfig.osEnv.include',
      'effectiveConfig.osEnv.mode',
      'effectiveConfig.python.envFiles',
      'effectiveConfig.python.environmentVariables',
      'effectiveConfig.python.envPrefixes',
      'effectiveConfig.python.fileOverridesOs',
      'effectiveConfig.python.nestedDelimiter',
      'effectiveConfig.export.defaultFormat',
      'effectiveConfig.refresh.debounceMs',
      'effectiveConfig.rust.configFiles',
      'effectiveConfig.rust.envPrefix',
      'effectiveConfig.rust.envPrefixSeparator',
      'effectiveConfig.rust.envSeparator',
      'effectiveConfig.rust.environmentVariables',
      'effectiveConfig.unmaskPatterns',
      'effectiveConfig.watch.extraGlobs',
    ].sort());
  });
});

describe('maskPatternsFor', () => {
  /** Validates that an ecosystem's patterns are appended to the global ones, and other kinds get only the global ones. */
  it('adds the ecosystem patterns after the global ones', () => {
    const s = { ...DEFAULT_SETTINGS, maskPatterns: ['*Key*'], maskPatternsByEcosystem: { python: ['*DSN*'] } };
    expect(maskPatternsFor(s, 'python')).toEqual(['*Key*', '*DSN*']);
    expect(maskPatternsFor(s, 'dotnet')).toEqual(['*Key*']);
  });
});

describe('discovery globs', () => {
  it('builds the marker glob from the marker file list', () => {
    expect(pythonMarkerGlob()).toBe(`**/{${PYTHON_MARKERS.join(',')}}`);
    expect(pythonMarkerGlob()).toBe('**/{pyproject.toml,requirements.txt,setup.py,setup.cfg,Pipfile}');
  });
});
