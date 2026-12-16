import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { withCustomLayers } from '../../src/customLayers/customLayers';
import { DotnetProvider } from '../../src/dotnet/dotnetProvider';
import type { ConfigTemplate } from '../../src/engine/gaps';
import { LaravelProvider } from '../../src/laravel/laravelProvider';
import { NodeProvider } from '../../src/node/nodeProvider';
import type { ConfigProvider, ProjectInfo } from '../../src/provider';
import { PythonProvider } from '../../src/python/pythonProvider';
import { RailsProvider } from '../../src/rails/railsProvider';
import { readEnvExample } from '../../src/sources/envExample';
import { memoryFs } from './support/memoryFs';

/** Project directory of the in-memory projects. */
const DIR = path.join('/p');

/** A project in {@link DIR}; the kind does not matter to a provider. */
const PROJECT: ProjectInfo = { id: 'p', name: 'p', dir: DIR, projectFile: path.join(DIR, 'package.json'), kind: 'x' };

/** Lists the declared keys of a template. */
const keys = (template: ConfigTemplate | undefined): string[] | undefined => template?.entries.map((e) => e.key);

describe('readEnvExample', () => {
  /** Validates that every declaration counts, with or without a value, and carries its position but stays free of values. */
  it('reads assignments and bare names with their positions', async () => {
    const fs = memoryFs({ '/p/.env.example': '# comment\nA=example\nB=\nC\n' });
    const template = await readEnvExample({ fs, osEnv: {} }, DIR);
    expect(template).toMatchObject({ label: '.env.example', rule: 'missing' });
    expect(template?.entries.map((e) => [e.key, e.value, e.location?.line])).toEqual([['A', null, 1], ['B', null, 2], ['C', null, 3]]);
  });

  /** Validates that a variable the OS sets is available to the app, so it is not declared as needed; case is ignored. */
  it('leaves out variables the OS sets', async () => {
    const fs = memoryFs({ '/p/.env.example': 'API_TOKEN=\nDB_HOST=\n' });
    expect(keys(await readEnvExample({ fs, osEnv: { api_token: 'x' } }, DIR))).toEqual(['DB_HOST']);
  });

  /** Validates that a line that cannot be read is reported with its position, while the other keys still count. */
  it('reports a malformed line', async () => {
    const fs = memoryFs({ '/p/.env.example': 'A=\n=oops\nB=\n' });
    const template = await readEnvExample({ fs, osEnv: {} }, DIR);
    expect(keys(template)).toEqual(['A', 'B']);
    expect(template?.diagnostics).toEqual([
      expect.objectContaining({ severity: 'warning', location: expect.objectContaining({ filePath: path.join(DIR, '.env.example'), line: 1 }) }),
    ]);
  });

  /** Validates that a project without the file has no template. */
  it('gives nothing without the file', async () => {
    expect(await readEnvExample({ fs: memoryFs({ '/p/.env': 'A=1' }), osEnv: {} }, DIR)).toBeUndefined();
  });
});

describe('ConfigProvider.readTemplate', () => {
  const fs = memoryFs({ '/p/.env.example': 'DB__HOST=\n', '/p/package.json': '{}' });

  /** Validates that Python splits names with its delimiter, so declared keys match the keys of its layers. */
  it('Python — .env.example with the nested delimiter', async () => {
    const provider = new PythonProvider({
      fs, osEnv: {}, workspaceRoot: DIR, envFiles: ['.env'], fileOverridesOs: false, envPrefixes: [], nestedDelimiter: '__', environmentVariables: [],
    });
    expect(keys(await provider.readTemplate(PROJECT))).toEqual(['DB:HOST']);
  });

  /** Validates that the ecosystems with flat variable names keep the names whole. */
  it.each<[string, ConfigProvider]>([
    ['Node', new NodeProvider({ fs, osEnv: {}, framework: 'auto' })],
    ['Laravel', new LaravelProvider({ fs, osEnv: {} })],
    ['Rails', new RailsProvider({ fs, osEnv: {} })],
  ])('%s — .env.example with whole names', async (_name, provider) => {
    expect(keys(await provider.readTemplate!(PROJECT))).toEqual(['DB__HOST']);
  });

  /** Builds a .NET provider over the given files and JSON layers. */
  const dotnet = (files: Record<string, string>, jsonLayers = ['appsettings.json', 'appsettings.{env}.json']): DotnetProvider =>
    new DotnetProvider({ fs: memoryFs(files), osEnv: {}, platform: 'linux', homeDir: '/h', jsonLayers });

  /** Validates that .NET declares the keys its base file leaves blank; filled keys and empty sections are no placeholders. */
  it('.NET — the blank values of appsettings.json', async () => {
    const template = await dotnet({ '/p/appsettings.json': '{"Api":{"Key":"","Url":"x","Name":null},"List":[],"Port":0}' }).readTemplate(PROJECT);
    expect(template).toMatchObject({ label: 'appsettings.json', rule: 'blank' });
    expect(keys(template)).toEqual(['Api:Key', 'Api:Name']);
  });

  /** Validates that a configured base file is used, and that without a base file or without the file there is no template. */
  it('.NET — follows the configured layers', async () => {
    const files = { '/p/base.json': '{"A":""}' };
    expect(await dotnet(files, ['settings.{env}.json', 'base.json']).readTemplate(PROJECT)).toMatchObject({ label: 'base.json' });
    expect(await dotnet(files, ['settings.{env}.json']).readTemplate(PROJECT)).toBeUndefined();
    expect(await dotnet(files).readTemplate(PROJECT)).toBeUndefined();
  });

  /** Validates that wrapping a provider for custom layers keeps its template, or the lack of one. */
  it('custom layers — passes the inner template through', async () => {
    const deps = { fs, setting: () => undefined, workspaceFolder: () => undefined };
    const inner = new RailsProvider({ fs, osEnv: {} });
    expect(keys(await withCustomLayers(inner, deps).readTemplate!(PROJECT))).toEqual(['DB__HOST']);
    const plain: ConfigProvider = { describe: (p) => inner.describe(p), buildLayers: (p, s) => inner.buildLayers(p, s) };
    expect(await withCustomLayers(plain, deps).readTemplate!(PROJECT)).toBeUndefined();
  });
});
