import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { mergeLayers } from '../../src/engine/merge';
import type { MergedEntry } from '../../src/engine/types';
import type { LayerBuild, ProjectInfo, Selection } from '../../src/provider';
import { DEFAULT_MASK_PATTERNS } from '../../src/settings';
import { SpringProvider, type SpringProviderOptions } from '../../src/spring/springProvider';
import { memoryFs } from './support/memoryFs';

/** Project directory of the in-memory fixture. */
const P = path.resolve('/p');

/** Workspace folder holding `.vscode/launch.json`. */
const W = path.resolve('/w');

/**
 * Converts a path to the forward-slash form used as in-memory file keys.
 * @param p Path to convert.
 * @returns The path with `/` separators.
 */
const fwd = (p: string): string => p.replace(/\\/g, '/');

/** Path of the base config file of the fixture. */
const BASE = path.join(P, 'src', 'main', 'resources', 'application.properties');

/** The Spring project of the fixture. */
const PROJECT: ProjectInfo = { id: P, name: 'p', dir: P, projectFile: path.join(P, 'pom.xml'), kind: 'spring' };

/** The launch configurations of the fixture: one applicable, one with a `cwd`, one for another project. */
const LAUNCH = JSON.stringify({
  configurations: [
    {
      type: 'java',
      name: 'App',
      projectName: 'p',
      envFile: '${workspaceFolder}/app.env',
      env: { SPRING_PROFILES_ACTIVE: 'dev', MY_APP_FOO: 'launch' },
      vmArgs: '-Dmy.app.foo=sys',
      args: ['--my.app.foo=cli'],
    },
    { type: 'java', name: 'Cwd', projectName: 'p', cwd: '${workspaceFolder}/run' },
    { type: 'java', name: 'Other', projectName: 'other' },
  ],
});

/** The in-memory fixture project and workspace. */
const FIXTURE: Record<string, string> = {
  [fwd(BASE)]: [
    'my.app.foo=file',
    'app.url=base-${server.port}',
    'server.port=9090',
    'spring.datasource.password=${DB_PASSWORD}',
    'spring.profiles.group.dev=db',
    'bad.ref=zzsecretzz-${nope}',
    'home.dir=${user.home}',
    'loop.a=${loop.b}',
    'loop.b=${loop.a}',
    '',
  ].join('\n'),
  [fwd(path.join(P, 'src', 'main', 'resources', 'application-dev.properties'))]: 'app.url=http://${server.host:localhost}:${server.port}\n',
  [fwd(path.join(P, 'src', 'main', 'resources', 'application-db.properties'))]: 'db.url=jdbc:x\n',
  [fwd(path.join(W, '.vscode', 'launch.json'))]: LAUNCH,
  [fwd(path.join(W, 'app.env'))]: 'MY_APP_FOO=fromfile\n',
  [fwd(path.join(W, 'run', 'application.properties'))]: 'from.cwd=1\n',
};

/**
 * Builds a provider over the fixture.
 * @param options Options replacing the defaults.
 * @param files Files replacing or adding to the fixture.
 * @returns The provider.
 */
const make = (options: Partial<SpringProviderOptions> = {}, files: Record<string, string> = {}): SpringProvider =>
  new SpringProvider({ fs: memoryFs({ ...FIXTURE, ...files }), osEnv: {}, workspaceFolder: W, ...options });

/**
 * Builds the layers of a selection and merges them.
 * @param provider The provider.
 * @param selection Launch configuration and active profiles.
 * @returns The build and the merged entries by key.
 */
const build = async (provider: SpringProvider, selection: Selection): Promise<{ build: LayerBuild; byKey: Map<string, MergedEntry> }> => {
  const result = await provider.buildLayers(PROJECT, selection);
  return { build: result, byKey: new Map(mergeLayers(result.layers, [...DEFAULT_MASK_PATTERNS]).map((e) => [e.key, e])) };
};

/** Validates the pickers and defaults that `SpringProvider.describe` reports. */
describe('SpringProvider.describe', () => {
  /**
   * Validates the pickers. Expected: applicable launch configurations (not the one for another project) as
   * profiles, the profile list each sets, the profile names found in files plus `default`, the first
   * configuration preselected with its profile list, the Spring label, separator, key style and watch globs.
   */
  it('describes launch configurations and profiles', async () => {
    const d = await make().describe(PROJECT);
    expect(d.profiles).toEqual(['App', 'Cwd']);
    expect(d.profileEnvironments).toEqual({ App: 'dev', Cwd: undefined });
    expect(d.environments).toEqual(['db', 'default', 'dev']);
    expect(d.defaultSelection).toEqual({ profile: 'App', environment: 'dev' });
    expect(d.mergeLabel).toBe('Simulated — Spring Boot 2.4+ default config data order');
    expect(d.envVarSeparator).toBe('_');
    expect(d.keyStyle).toBe('spring');
    expect(d.watchGlobs).toEqual([
      'src/main/resources/**/application*.{properties,yml,yaml}',
      'src/main/resources/**/bootstrap*.{properties,yml,yaml}',
      'application*.{properties,yml,yaml}',
      'bootstrap*.{properties,yml,yaml}',
      'config/**/application*.{properties,yml,yaml}',
      'config/**/bootstrap*.{properties,yml,yaml}',
    ]);
  });

  /**
   * Validates the default selection without launch configurations. Expected: `SPRING_PROFILES_ACTIVE` from the
   * OS environment wins, then the base `spring.profiles.active`, then `default`; no profile is preselected.
   */
  it('defaults to the OS profile, then the base file, then default', async () => {
    const none = { workspaceFolder: undefined };
    expect((await make({ ...none, osEnv: { SPRING_PROFILES_ACTIVE: 'local' } }).describe(PROJECT)).defaultSelection).toEqual({ environment: 'local' });
    expect((await make(none, { [fwd(BASE)]: 'spring.profiles.active=db\n' }).describe(PROJECT)).defaultSelection).toEqual({ environment: 'db' });
    const d = await make(none).describe(PROJECT);
    expect(d.profiles).toEqual([]);
    expect(d.defaultSelection).toEqual({ environment: 'default' });
  });

  /**
   * Validates that a first configuration which sets no profile list leaves the default selection to the
   * environment and files. Expected: the configuration is preselected and `environment` is `default`.
   */
  it('keeps the file default when the first configuration sets no profiles', async () => {
    const launch = JSON.stringify({ configurations: [{ type: 'java', name: 'Bare' }] });
    const d = await make({}, { [fwd(path.join(W, '.vscode', 'launch.json'))]: launch }).describe(PROJECT);
    expect(d.defaultSelection).toEqual({ profile: 'Bare', environment: 'default' });
  });
});

/** Validates the layers, ordering, placeholders and diagnostics that `SpringProvider.buildLayers` produces. */
describe('SpringProvider.buildLayers', () => {
  /**
   * Validates relaxed binding against the OS environment. Expected: `MY_APP_FOO` overrides `my.app.foo` from the
   * file (winner from `envOs`, the file value overridden), `PATH` is not shown and `SPRING_MAIN_BANNER_MODE` is.
   */
  it('lets OS env vars override file properties by relaxed binding', async () => {
    const { byKey } = await build(make({ osEnv: { MY_APP_FOO: 'env', PATH: '/bin', SPRING_MAIN_BANNER_MODE: 'off' } }), { environment: 'dev' });
    const foo = byKey.get('my:app:foo');
    expect(foo?.value).toBe('env');
    expect(foo?.winner.layerId).toBe('envOs');
    expect(foo?.overridden.map((c) => c.value)).toEqual(['file']);
    expect(byKey.has('path')).toBe(false);
    expect(byKey.get('spring:main:banner:mode')?.value).toBe('off');
  });

  /**
   * Validates the launch configuration layers. Expected: after the OS layer come the env file, the
   * configuration's `env`, its system properties and its command line, in that order, so the command line wins.
   */
  it('adds the selected launch configuration layers in precedence order', async () => {
    const { build: result, byKey } = await build(make({ osEnv: { MY_APP_FOO: 'env' } }), { profile: 'App', environment: 'dev' });
    const labels = result.layers.map((l) => l.label);
    expect(labels.slice(-5)).toEqual([
      'Environment (OS)',
      'Env file (launch.json: App)',
      'Environment (launch.json: App)',
      'System properties (App)',
      'Command line (App)',
    ]);
    expect(result.layers.slice(-4).map((l) => l.kind)).toEqual(['envFile', 'envProfile', 'systemProperties', 'commandLine']);
    const foo = byKey.get('my:app:foo');
    expect(foo?.value).toBe('cli');
    expect(foo?.overridden.map((c) => c.value)).toEqual(['file', 'env', 'fromfile', 'launch', 'sys']);
  });

  /**
   * Validates `cwd`. Expected: with the `Cwd` configuration the `file:./` location moves to its directory, so
   * `from.cwd` is loaded; without a configuration it is not.
   */
  it('moves the file locations to the configuration cwd', async () => {
    expect((await build(make(), { profile: 'Cwd', environment: 'default' })).byKey.get('from:cwd')?.value).toBe('1');
    expect((await build(make(), { environment: 'default' })).byKey.has('from:cwd')).toBe(false);
  });

  /**
   * Validates placeholder resolution on the winning contribution only. Expected: the winner shows the resolved
   * text with its original location and the display key of what it read; the overridden contribution keeps its
   * raw text.
   */
  it('resolves placeholders on the winner and keeps overridden text raw', async () => {
    const { byKey } = await build(make(), { environment: 'dev' });
    const url = byKey.get('app:url');
    expect(url?.value).toBe('http://localhost:9090');
    expect(url?.winner.references).toEqual(['server:port']);
    expect(url?.winner.location?.filePath).toBe(path.join(P, 'src', 'main', 'resources', 'application-dev.properties'));
    expect(url?.winner.location?.line).toBe(0);
    expect(url?.overridden.map((c) => c.value)).toEqual(['base-${server.port}']);
  });

  /**
   * Validates a placeholder that reads an OS variable the file keys do not mention. Expected: the variable is
   * added to the OS layer, the value resolves, and both it and the property that reads it are masked.
   */
  it('adds OS variables read by placeholders and masks them', async () => {
    const { build: result, byKey } = await build(make({ osEnv: { DB_PASSWORD: 'hunter2' } }), { environment: 'default' });
    const os = result.layers.find((l) => l.id === 'envOs');
    expect(os?.entries.map((e) => e.key)).toEqual(['db:password']);
    expect(byKey.get('spring:datasource:password')?.value).toBe('hunter2');
    expect(byKey.get('spring:datasource:password')?.sensitive).toBe(true);
    expect(byKey.get('db:password')?.sensitive).toBe(true);
  });

  /**
   * Validates placeholder diagnostics. Expected: `${user.home}` is an info, `${nope}` a warning at the value's
   * location, a cycle an error, and no message contains a property value.
   */
  it('reports unresolved placeholders without quoting values', async () => {
    const { build: result, byKey } = await build(make({ osEnv: { DB_PASSWORD: 'hunter2' } }), { environment: 'default' });
    const d = result.diagnostics;
    expect(d.some((x) => x.severity === 'info' && x.location?.line === 6 && x.location.filePath === BASE)).toBe(true);
    expect(d.some((x) => x.severity === 'warning' && x.location?.line === 5 && x.location.filePath === BASE)).toBe(true);
    expect(d.some((x) => x.severity === 'error' && x.location?.filePath === BASE && [7, 8].includes(x.location.line))).toBe(true);
    const text = d.map((x) => x.message).join('\n');
    for (const value of ['zzsecretzz', 'hunter2', 'base-']) {
      expect(text).not.toContain(value);
    }
    expect(byKey.get('bad:ref')?.value).toBe('zzsecretzz-${nope}');
  });

  /**
   * Validates the notes. Expected: `SPRING_APPLICATION_JSON` gives an info saying it is not simulated, and the
   * final profiles are reported as `Active profiles: dev, db`.
   */
  it('notes SPRING_APPLICATION_JSON and the active profiles', async () => {
    const { build: result } = await build(make({ osEnv: { SPRING_APPLICATION_JSON: '{}' } }), { environment: 'dev' });
    expect(result.diagnostics.some((x) => x.severity === 'info' && x.message.includes('SPRING_APPLICATION_JSON') && x.message.includes('not simulated'))).toBe(true);
    expect(result.diagnostics.some((x) => x.severity === 'info' && x.message === 'Active profiles: dev, db')).toBe(true);
  });

  /**
   * Validates a selected configuration that does not exist. Expected: a warning and the file and OS layers
   * only.
   */
  it('warns about an unknown launch configuration', async () => {
    const { build: result } = await build(make(), { profile: 'Nope', environment: 'default' });
    expect(result.diagnostics.some((x) => x.severity === 'warning' && x.message.includes('Nope'))).toBe(true);
    expect(result.layers.every((l) => l.kind === 'springConfig')).toBe(true);
  });

  /**
   * Validates the watch targets. Expected: the config files loaded or probed, `launch.json`, the build file and
   * the selected configuration's `envFile`.
   */
  it('watches config files, launch.json, the build file and the env file', async () => {
    const { build: result } = await build(make(), { profile: 'App', environment: 'dev' });
    expect(result.watchPaths).toContain(BASE);
    expect(result.watchPaths).toContain(path.join(P, 'src', 'main', 'resources', 'application-dev.properties'));
    expect(result.watchPaths).toContain(path.join(W, '.vscode', 'launch.json'));
    expect(result.watchPaths).toContain(PROJECT.projectFile);
    expect(result.watchPaths).toContain(path.join(W, 'app.env'));
  });
});

/** The `launch.json` path of the in-memory workspace. */
const LAUNCH_FILE = fwd(path.join(W, '.vscode', 'launch.json'));

/**
 * Builds a provider whose only launch configuration is `X`, with an extra `application-extra` profile file.
 * @param entry Fields of the `X` configuration besides type, name and projectName.
 * @param options Options replacing the defaults.
 * @param files Additional files.
 * @returns The provider.
 */
const makeLaunch = (entry: Record<string, unknown>, options: Partial<SpringProviderOptions> = {}, files: Record<string, string> = {}): SpringProvider =>
  make(options, {
    [LAUNCH_FILE]: JSON.stringify({ configurations: [{ type: 'java', name: 'X', projectName: 'p', ...entry }] }),
    [fwd(path.join(P, 'src', 'main', 'resources', 'application-extra.properties'))]: 'extra.key=1\n',
    ...files,
  });

/** Validates profiles included from the OS environment and the launch configuration. */
describe('SpringProvider launch and environment profile includes', () => {
  /**
   * Validates every source of `spring.profiles.include` outside the config files. Expected: for the OS
   * environment, the configuration's `env`, its `envFile`, `vmArgs` and `args`, the included profile is loaded
   * (its file contributes `extra.key`) and listed before the selected profile and its group, as for file includes.
   */
  it.each([
    ['OS env', {}, { osEnv: { SPRING_PROFILES_INCLUDE: 'extra' } }, {}],
    ['launch env', { env: { SPRING_PROFILES_INCLUDE: 'extra' } }, {}, {}],
    ['envFile', { envFile: '${workspaceFolder}/inc.env' }, {}, { [fwd(path.join(W, 'inc.env'))]: 'SPRING_PROFILES_INCLUDE=extra\n' }],
    ['vmArgs', { vmArgs: '-Dspring.profiles.include=extra' }, {}, {}],
    ['args', { args: ['--spring.profiles.include=extra'] }, {}, {}],
  ])('adds the profile included through %s', async (_name, entry, options, files) => {
    const { build: result, byKey } = await build(makeLaunch(entry, options, files), { profile: 'X', environment: 'dev' });
    expect(result.diagnostics).toContainEqual({ severity: 'info', message: 'Active profiles: extra, dev, db' });
    expect(byKey.get('extra:key')?.value).toBe('1');
  });

  /**
   * Validates that includes are additive. Source: spring-boot `ConfigDataEnvironment.getIncludedProfiles`
   * (core/spring-boot/src/main/java/org/springframework/boot/context/config/ConfigDataEnvironment.java) loops
   * over every contributor, binds `spring.profiles.include` from each source separately and does
   * `result.addAll(includes)` into a `LinkedHashSet`. The contributor iterator (`ConfigDataEnvironmentContributor`)
   * yields in priority order, highest first, and the existing property sources (command line, system properties,
   * environment) rank above the config data documents. Expected: with an include in every source, the list is
   * command line, system properties, launch env, envFile, OS env, then the file's, without duplicates.
   */
  it('adds includes from every source, highest priority first', async () => {
    const files = { [fwd(BASE)]: 'spring.profiles.include=fromfile,cli\n', [fwd(path.join(W, 'inc.env'))]: 'SPRING_PROFILES_INCLUDE=fromenvfile\n' };
    const provider = makeLaunch(
      { args: ['--spring.profiles.include=cli'], vmArgs: '-Dspring.profiles.include=sys', env: { SPRING_PROFILES_INCLUDE: 'launchenv' }, envFile: '${workspaceFolder}/inc.env' },
      { osEnv: { SPRING_PROFILES_INCLUDE: 'os' } },
      files,
    );
    const { build: result } = await build(provider, { profile: 'X', environment: '' });
    expect(result.diagnostics).toContainEqual({ severity: 'info', message: 'Active profiles: cli, sys, launchenv, fromenvfile, os, fromfile' });
  });
});

/** Validates the notes for keys this simulation does not follow. */
describe('SpringProvider unsimulated keys', () => {
  /**
   * Returns the not-simulated notes of a build.
   * @param result The build.
   * @returns Messages of the info diagnostics that say something is not simulated.
   */
  const notes = (result: LayerBuild): string[] => result.diagnostics.filter((d) => d.severity === 'info' && d.message.includes('is not simulated;')).map((d) => d.message);

  /**
   * Validates detection outside files. Expected: `spring.config.location` and `spring.config.import` set in
   * the OS env, launch `env`, `envFile`, `vmArgs` and `args` each give one note that does not quote the value.
   */
  it('notes spring.config keys set in env, envFile, vmArgs and args', async () => {
    const provider = makeLaunch(
      { env: { SPRING_CONFIG_IMPORT: 'optional:secret1' }, envFile: '${workspaceFolder}/x.env', vmArgs: '-Dspring.config.name=secret2', args: ['--spring.config.location=secret3'] },
      { osEnv: { SPRING_CONFIG_ADDITIONALLOCATION: 'secret4' } },
      { [fwd(path.join(W, 'x.env'))]: 'SPRING_APPLICATION_JSON={"a":"secret5"}\n' },
    );
    const { build: result } = await build(provider, { profile: 'X', environment: 'default' });
    const messages = notes(result);
    expect(messages.map((m) => m.split(' ')[0]).sort()).toEqual(
      ['SPRING_APPLICATION_JSON', 'spring.config.additional-location', 'spring.config.import', 'spring.config.location', 'spring.config.name'].sort(),
    );
    expect(messages.join('\n')).not.toContain('secret');
  });

  /**
   * Validates one note per key overall. Expected: `spring.config.import` set in a file, the OS env and the
   * command line yields a single note.
   */
  it('emits one note per key across files and other sources', async () => {
    const provider = makeLaunch({ args: ['--spring.config.import=a'] }, { osEnv: { SPRING_CONFIG_IMPORT: 'b' } }, { [fwd(BASE)]: 'spring.config.import=c\n' });
    const { build: result } = await build(provider, { profile: 'X', environment: 'default' });
    expect(notes(result).filter((m) => m.startsWith('spring.config.import'))).toHaveLength(1);
  });
});
