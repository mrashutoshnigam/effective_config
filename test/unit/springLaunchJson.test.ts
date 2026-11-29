import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { parseJavaLaunchConfigs, configProfiles, configAppliesTo } from '../../src/spring/launchJson';
import type { JavaLaunchConfig } from '../../src/spring/launchJson';

/** Path recorded in diagnostics of the parsed launch file. */
const FILE = '/ws/.vscode/launch.json';

/** Workspace folder of the tests, in the platform's path form. */
const ROOT = path.resolve('/ws');

/** Expansion context: the workspace folder and an OS environment with only `HOME`. */
const CTX ={ workspaceFolder: ROOT, osEnv: { HOME: '/home/u' } };

/** Builds a minimal configuration for the pure-function tests. */
function cfg(over: Partial<JavaLaunchConfig>): JavaLaunchConfig {
  return { name: 'c', env: {}, systemProperties: {}, commandLine: {}, ...over };
}

/** Parses a single-configuration launch.json built from `entry` and returns that configuration. */
function parseOne(entry: Record<string, unknown>): JavaLaunchConfig {
  const text = JSON.stringify({ configurations: [{ type: 'java', name: 'A', ...entry }] });
  return parseJavaLaunchConfigs(text, FILE, CTX).configs[0];
}

/** Validates which launch.json entries are read and how their fields are parsed. */
describe('parseJavaLaunchConfigs', () => {
  /** Only type "java" entries with a string name are returned, in source order; comments and trailing commas are tolerated. */
  it('returns only java configs with a string name, in source order, tolerating comments and trailing commas', () => {
    const text = `{ // c
      "configurations": [
        { "type": "java", "name": "B", },
        { "type": "node", "name": "N" },
        { "type": "java" },
        { "type": "java", "name": 3 },
        { "type": "java", "name": "A" },
      ], }`;
    const { configs, diagnostics } = parseJavaLaunchConfigs(text, FILE, CTX);
    expect(diagnostics).toEqual([]);
    expect(configs.map((c) => c.name)).toEqual(['B', 'A']);
  });

  /** vmArgs given as a string or an array both yield system properties; a bare -Dk gives an empty value. */
  it('parses vmArgs from a string and from an array into system properties', () => {
    const expected = { 'server.port': '9090', flag: '', q: 'a b' };
    expect(parseOne({ vmArgs: '-Dserver.port=9090 -Dflag "-Dq=a b"' }).systemProperties).toEqual(expected);
    expect(parseOne({ vmArgs: ['-Dserver.port=9090', '-Dflag', '-Dq=a b'] }).systemProperties).toEqual(expected);
  });

  /** args --k=v become command-line properties, bare --k gives an empty value, other args are ignored. */
  it('parses args into command-line properties and ignores non-"--" arguments', () => {
    const c = parseOne({ args: '--spring.profiles.active=dev --debug positional -x' });
    expect(c.commandLine).toEqual({ 'spring.profiles.active': 'dev', debug: '' });
    expect(parseOne({ args: ['--a=1', 'b'] }).commandLine).toEqual({ a: '1' });
  });

  /** ${workspaceFolder}, ${workspaceFolderBasename} and ${env:NAME} are expanded in cwd, env, vmArgs and args. */
  it('expands workspace and env variables in cwd, env, vmArgs and args', () => {
    const c = parseOne({
      cwd: '${workspaceFolder}/svc',
      env: { A: '${workspaceFolderBasename}-${env:HOME}' },
      vmArgs: '-Dp=${workspaceFolder}',
      args: ['--h=${env:HOME}'],
    });
    expect(c.cwd).toBe(path.resolve(ROOT, 'svc'));
    expect(c.env).toEqual({ A: 'ws-/home/u' });
    expect(c.systemProperties).toEqual({ p: ROOT });
    expect(c.commandLine).toEqual({ h: '/home/u' });
  });

  /**
   * `${env:NAME}` reads only own properties of the OS environment. Expected: `${env:constructor}` (an
   * inherited Object member) expands to the empty string, not to a function's source text.
   */
  it('does not read inherited properties for ${env:NAME}', () => {
    expect(parseOne({ env: { A: '[${env:constructor}][${env:__proto__}]' } }).env).toEqual({ A: '[][]' });
  });

  /** Relative cwd and envFile resolve against the workspace folder. */
  it('resolves relative cwd and envFile against the workspace folder', () => {
    const c = parseOne({ cwd: 'svc', envFile: '${workspaceFolder}/.env' });
    expect(c.cwd).toBe(path.resolve(ROOT, 'svc'));
    expect(c.envFile).toBe(path.resolve(ROOT, '.env'));
    expect(parseOne({ envFile: 'cfg/.env' }).envFile).toBe(path.resolve(ROOT, 'cfg/.env'));
  });

  /** projectName is carried through and env values are stringified. */
  it('keeps projectName and stringifies env values', () => {
    const c = parseOne({ projectName: 'api', env: { N: 5, B: true } });
    expect(c.projectName).toBe('api');
    expect(c.env).toEqual({ N: '5', B: 'true' });
  });

  /** Invalid JSON yields no configs and exactly one error diagnostic that does not quote values. */
  it('reports invalid JSON as one error diagnostic and no configs', () => {
    const { configs, diagnostics } = parseJavaLaunchConfigs('{ "configurations": [ { "name": "A" "env": {"S":"hunter2"} } ] }', FILE, CTX);
    expect(configs).toEqual([]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].severity).toBe('error');
    expect(diagnostics[0].message).not.toContain('hunter2');
  });
});

/** Validates which profile list a configuration sets and with what precedence. */
describe('configProfiles', () => {
  /** args beats vmArgs beats env; a configuration setting none gives undefined. */
  it('prefers args over vmArgs over env and returns undefined when none is set', () => {
    const all = cfg({
      commandLine: { 'spring.profiles.active': 'a' },
      systemProperties: { 'spring.profiles.active': 'v' },
      env: { SPRING_PROFILES_ACTIVE: 'e' },
    });
    expect(configProfiles(all)).toBe('a');
    expect(configProfiles({ ...all, commandLine: {} })).toBe('v');
    expect(configProfiles({ ...all, commandLine: {}, systemProperties: {} })).toBe('e');
    expect(configProfiles(cfg({}))).toBeUndefined();
  });
});

/** Validates which projects a configuration is listed for. */
describe('configAppliesTo', () => {
  const project = { name: 'api', dir: path.resolve('/ws/api') };

  /** projectName equal to the project name matches; a different one does not. */
  it('matches by projectName', () => {
    expect(configAppliesTo(cfg({ projectName: 'api' }), project)).toBe(true);
    expect(configAppliesTo(cfg({ projectName: 'other' }), project)).toBe(false);
  });

  /** cwd equal to the project directory (path-normalized) matches; another directory does not. */
  it('matches by cwd after path normalization', () => {
    expect(configAppliesTo(cfg({ cwd: path.resolve('/ws/api/../api/') }), project)).toBe(true);
    expect(configAppliesTo(cfg({ cwd: path.resolve('/ws/web') }), project)).toBe(false);
  });

  /** On win32 the cwd comparison ignores case; elsewhere it is exact. */
  it('compares cwd case-insensitively only on win32', () => {
    const upper = cfg({ cwd: project.dir.toUpperCase() });
    expect(configAppliesTo(upper, project)).toBe(process.platform === 'win32');
  });

  /** A configuration with neither projectName nor cwd applies to every project. */
  it('applies to every project when it has neither projectName nor cwd', () => {
    expect(configAppliesTo(cfg({}), project)).toBe(true);
  });
});
