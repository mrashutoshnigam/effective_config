import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { DotnetProvider } from '../../src/dotnet/dotnetProvider';
import { DEFAULT_JSON_LAYERS } from '../../src/dotnet/environments';
import { DEFAULT_VIPER_SETTINGS } from '../../src/go/settings';
import { ViperProvider } from '../../src/go/viperProvider';
import { NodeProvider } from '../../src/node/nodeProvider';
import { LaravelProvider } from '../../src/laravel/laravelProvider';
import { DEFAULT_ENV_FILES, DEFAULT_ENV_NAME_VARIABLES } from '../../src/python/environments';
import { PythonProvider } from '../../src/python/pythonProvider';
import { RailsProvider } from '../../src/rails/railsProvider';
import { ConfigRsProvider } from '../../src/rust/configRsProvider';
import { DEFAULT_CONFIG_RS_SETTINGS } from '../../src/rust/settings';
import { SpringProvider } from '../../src/spring/springProvider';
import { mergeLayers } from '../../src/engine/merge';
import { nodeFileSystem } from '../../src/sources/fileSystem';
import type { OsEnvPolicy } from '../../src/sources/osEnvPolicy';
import type { Layer } from '../../src/engine/types';
import type { LayerBuild, ProjectInfo, Selection } from '../../src/provider';
import { memoryFs } from './support/memoryFs';

const FIXTURES = path.resolve(__dirname, '../fixtures');

/** Policies under test; `filtered` with no globs is the default. */
const FILTERED: OsEnvPolicy = { mode: 'filtered', include: [], exclude: [] };
const ALL: OsEnvPolicy = { mode: 'all', include: [], exclude: [] };
const NONE: OsEnvPolicy = { mode: 'none', include: [], exclude: [] };

/**
 * Lists the OS layer's keys in a comparable form.
 * @param build The provider's build.
 * @returns Lower-cased keys with `:`, `.` and `_` folded to `_`; empty when there is no OS layer.
 */
const osKeys = (build: LayerBuild): string[] => {
  const layer = build.layers.find((l: Layer) => l.kind === 'envOs');
  return (layer?.entries ?? []).map((e) => e.key.toLowerCase().replace(/[:.]/g, '_')).sort();
};

/** Describes one provider: how to build its OS layer for an environment and policy. */
interface Case {
  name: string;
  /** The variable the provider finds relevant by itself. */
  relevant: string;
  /** Builds the provider's OS-layer keys. */
  keys: (osEnv: Record<string, string>, policy?: OsEnvPolicy) => Promise<string[]>;
  /** True when the provider derives its OS layer from key rules, so `all` cannot widen it. */
  derived?: boolean;
}

const dotnetProject: ProjectInfo = { id: 'WebApp', name: 'WebApp', dir: path.join(FIXTURES, 'WebApp'), projectFile: path.join(FIXTURES, 'WebApp', 'WebApp.csproj'), kind: 'dotnet' };
const pyDir = path.join(FIXTURES, 'PyApp');
const pyProject: ProjectInfo = { id: 'PyApp', name: 'PyApp', dir: pyDir, projectFile: path.join(pyDir, 'pyproject.toml'), kind: 'python' };
const SPRING_DIR = path.resolve('/p');
const springProject: ProjectInfo = { id: SPRING_DIR, name: 'p', dir: SPRING_DIR, projectFile: path.join(SPRING_DIR, 'pom.xml'), kind: 'spring' };
const goDir = path.join('/g');
const goProject: ProjectInfo = { id: 'g', name: 'g', dir: goDir, projectFile: path.join(goDir, 'go.mod'), kind: 'go' };
const rustDir = path.join('/c');
const rustProject: ProjectInfo = { id: 'c', name: 'c', dir: rustDir, projectFile: path.join(rustDir, 'Cargo.toml'), kind: 'rust' };
const appDir = path.join('/a');
const APP_FILES = { laravel: 'artisan', rails: 'Gemfile', node: 'package.json' } as const;
const appProject = (kind: keyof typeof APP_FILES): ProjectInfo => ({ id: 'a', name: 'a', dir: appDir, projectFile: path.join(appDir, APP_FILES[kind]), kind });
const dev: Selection = { environment: 'development' };

const CASES: Case[] = [
  {
    name: '.NET', relevant: 'Logging__Level',
    keys: async (osEnv, osEnvPolicy) => osKeys(await new DotnetProvider({
      fs: nodeFileSystem, osEnv, platform: 'win32', homeDir: 'C:\\H', jsonLayers: DEFAULT_JSON_LAYERS, osEnvPolicy,
    }).buildLayers(dotnetProject, { environment: 'Development' })),
  },
  {
    name: 'Python', relevant: 'APP_NAME',
    keys: async (osEnv, osEnvPolicy) => osKeys(await new PythonProvider({
      fs: nodeFileSystem, osEnv, workspaceRoot: FIXTURES, envFiles: DEFAULT_ENV_FILES, fileOverridesOs: false,
      envPrefixes: ['APP_'], nestedDelimiter: '__', environmentVariables: DEFAULT_ENV_NAME_VARIABLES, osEnvPolicy,
    }).buildLayers(pyProject, { environment: 'development' })),
  },
  {
    name: 'Node', relevant: 'APP_NAME',
    keys: async (osEnv, osEnvPolicy) => osKeys(await new NodeProvider({
      fs: memoryFs({ '/a/package.json': '{}', '/a/.env': 'APP_NAME=file\n' }), osEnv, osEnvPolicy, framework: 'generic',
    }).buildLayers(appProject('node'), dev)),
  },
  {
    name: 'Spring', relevant: 'SPRING_PROFILES_ACTIVE',
    keys: async (osEnv, osEnvPolicy) => osKeys(await new SpringProvider({
      fs: memoryFs({ [path.join(SPRING_DIR, 'src/main/resources/application.properties').replace(/\\/g, '/')]: 'a.b=1\n' }),
      osEnv, workspaceFolder: path.resolve('/w'), osEnvPolicy,
    }).buildLayers(springProject, dev)),
  },
  {
    name: 'Laravel', relevant: 'APP_NAME',
    keys: async (osEnv, osEnvPolicy) => osKeys(await new LaravelProvider({
      fs: memoryFs({ '/a/.env': 'APP_NAME=file\n' }), osEnv, osEnvPolicy,
    }).buildLayers(appProject('laravel'), dev)),
  },
  {
    name: 'Rails', relevant: 'APP_NAME',
    keys: async (osEnv, osEnvPolicy) => osKeys(await new RailsProvider({
      fs: memoryFs({ '/a/.env': 'APP_NAME=file\n' }), osEnv, osEnvPolicy,
    }).buildLayers(appProject('rails'), dev)),
  },
  {
    name: 'Viper', relevant: 'LOG_LEVEL', derived: true,
    keys: async (osEnv, osEnvPolicy) => osKeys(await new ViperProvider({
      fs: memoryFs({ '/g/go.mod': 'module x\n\nrequire github.com/spf13/viper v1.19.0\n', '/g/config/config.yaml': 'log:\n  level: info\n' }),
      osEnv, settings: { ...DEFAULT_VIPER_SETTINGS }, osEnvPolicy,
    }).buildLayers(goProject, { environment: 'default' })),
  },
  {
    name: 'config-rs', relevant: 'APP__DEBUG', derived: true,
    keys: async (osEnv, osEnvPolicy) => osKeys(await new ConfigRsProvider({
      fs: memoryFs({ '/c/Cargo.toml': '[dependencies]\nconfig = "0.14"\n', '/c/config/default.toml': 'debug = false\n' }),
      osEnv, settings: { ...DEFAULT_CONFIG_RS_SETTINGS, envPrefix: 'APP' }, osEnvPolicy,
    }).buildLayers(rustProject, { environment: 'development' })),
  },
];

/** Variable no provider finds relevant by itself. */
const UNRELATED = 'ZZZ_UNRELATED';

describe.each(CASES)('OS environment mode — $name', (c) => {
  const env = (): Record<string, string> => ({ [c.relevant]: 'r', [UNRELATED]: 'u' });

  /** Validates back-compat: with no policy and with the default policy the OS layer shows only the relevant variable. */
  it('filtered (default) keeps only what the provider finds relevant', async () => {
    const keys = await c.keys(env());
    expect(keys).toHaveLength(1);
    expect(await c.keys(env(), FILTERED)).toEqual(keys);
  });

  /** Validates that `none` removes the OS layer. */
  it('none shows no OS layer', async () => {
    expect(await c.keys(env(), NONE)).toEqual([]);
  });

  /** Validates that `all` shows unrelated variables too; derived providers keep their rules. */
  it('all shows every variable where the provider can key it', async () => {
    const keys = await c.keys(env(), ALL);
    expect(keys.some((k) => k.includes('zzz_unrelated'))).toBe(!c.derived);
    expect(keys.length).toBeGreaterThan(0);
  });

  /** Validates that exclude drops the relevant variable. */
  it('exclude removes a matching variable', async () => {
    expect(await c.keys(env(), { ...FILTERED, exclude: [c.relevant.toLowerCase()] })).toEqual([]);
  });

  /** Validates that include adds an unrelated variable in filtered mode where the provider can key it. */
  it('include adds a matching variable', async () => {
    const keys = await c.keys(env(), { ...FILTERED, include: ['zzz_*'] });
    expect(keys.some((k) => k.includes('zzz_unrelated'))).toBe(!c.derived);
  });
});

describe('OS environment mode — Spring placeholders', () => {
  const OS = { FOO: 'foo', DB_SECRET: 's3', APP_REGION: 'eu', APP_ZONE: 'os', JAVA_HOME: '/jdk' };
  const TEXT = ['app.name=n', 'app.zone=file', 'exact=x-${FOO}', 'pw=${DB_SECRET}', 'relaxed=x-${app.region}', 'both=${app.zone}', 'jvm=${java.home}/lib', ''].join('\n');

  /**
   * Builds the fixture under a policy.
   * @param osEnvPolicy The policy.
   * @returns The OS layer's keys, the merged result by key, and the diagnostic messages.
   */
  const build = async (osEnvPolicy: OsEnvPolicy) => {
    const built = await new SpringProvider({
      fs: memoryFs({ [path.join(SPRING_DIR, 'src/main/resources/application.properties').replace(/\\/g, '/')]: TEXT }),
      osEnv: OS, workspaceFolder: path.resolve('/w'), osEnvPolicy,
    }).buildLayers(springProject, dev);
    const merged = new Map(mergeLayers(built.layers, ['*secret*']).map((m) => [m.key, m]));
    return { os: osKeys(built), merged, messages: built.diagnostics.map((d) => d.message) };
  };

  /**
   * The policy only controls what is displayed, so every mode must resolve placeholders alike: exact and
   * relaxed names read the OS environment, and a JVM property is never taken from a similarly named variable.
   * Expected: the same values and diagnostics as `filtered` in every mode.
   */
  it.each([
    ['filtered', FILTERED],
    ['all', ALL],
    ['none', NONE],
    ['filtered with exclude', { ...FILTERED, exclude: ['*'] }],
    ['all with exclude', { ...ALL, exclude: ['*'] }],
  ])('%s resolves placeholders from the full OS environment', async (_name, policy) => {
    const { merged, messages } = await build(policy);
    expect(['exact', 'pw', 'relaxed', 'both', 'jvm'].map((k) => merged.get(k)?.value)).toEqual(['x-foo', 's3', 'x-eu', 'os', '${java.home}/lib']);
    expect(merged.get('pw')?.sensitive).toBe(true);
    expect(messages).toEqual(['Active profiles: development', "A JVM system property read by 'jvm' is not simulated"]);
  });

  /**
   * A placeholder must not bring back a variable the policy hides. Expected: no OS layer under `none` or a
   * full exclude; only the excluded variable is missing under a narrower one.
   */
  it('does not add a hidden variable read by a placeholder to the OS layer', async () => {
    expect((await build(NONE)).os).toEqual([]);
    expect((await build({ ...FILTERED, exclude: ['*'] })).os).toEqual([]);
    expect((await build({ ...ALL, exclude: ['*'] })).os).toEqual([]);
    expect((await build({ ...FILTERED, exclude: ['db_*'] })).os).toEqual(['app_region', 'app_zone', 'foo']);
  });
});
