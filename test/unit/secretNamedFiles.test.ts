import { describe, it, expect } from 'vitest';
import { readdirSync, existsSync } from 'node:fs';
import * as path from 'node:path';
import { ComposeProvider } from '../../src/compose/composeProvider';
import { withCustomLayers } from '../../src/customLayers/customLayers';
import { DotnetProvider } from '../../src/dotnet/dotnetProvider';
import { DEFAULT_JSON_LAYERS } from '../../src/dotnet/environments';
import { NO_OVERLAY } from '../../src/go/projectDiscovery';
import { DEFAULT_VIPER_SETTINGS } from '../../src/go/settings';
import { ViperProvider } from '../../src/go/viperProvider';
import { HelmProvider } from '../../src/helm/helmProvider';
import { KubernetesProvider } from '../../src/kubernetes/kubernetesProvider';
import { LaravelProvider } from '../../src/laravel/laravelProvider';
import { NodeProvider } from '../../src/node/nodeProvider';
import type { ViewNode, ViewState } from '../../src/panel/messages';
import { PanelSession } from '../../src/panel/session';
import type { ConfigProvider, ProjectInfo, Selection } from '../../src/provider';
import { DEFAULT_ENV_FILES, DEFAULT_ENV_NAME_VARIABLES } from '../../src/python/environments';
import { PythonProvider } from '../../src/python/pythonProvider';
import { RailsProvider } from '../../src/rails/railsProvider';
import { ConfigRsProvider } from '../../src/rust/configRsProvider';
import { DEFAULT_CONFIG_RS_SETTINGS } from '../../src/rust/settings';
import type { FileSystem } from '../../src/sources/fileSystem';
import { SpringProvider } from '../../src/spring/springProvider';
import { memoryFs } from './support/memoryFs';

/** Project directory, absolute with a drive letter on Windows, as VS Code reports it. */
const DIR = path.resolve('/p');

/** The value that must never reach the webview from a secret-named file. */
const CANARY = 'canary-value';

/** One way for an ecosystem to read a value from a file whose name the test chooses. */
interface Case {
  /** Ecosystem folder under `src`. */
  ecosystem: string;
  /** How the file is read, for the test title. */
  via: string;
  /**
   * Builds the project's files, relative to the project folder.
   * @param word Word in the file's path: `secret`, or a harmless one.
   */
  files(word: string): Record<string, string>;
  /** Builds the provider over the files. */
  provider(fs: FileSystem): ConfigProvider;
  /**
   * The selection that makes the provider read the file.
   * @param word The same word as given to {@link Case.files}.
   */
  selection(word: string): Selection;
  /** Key holding {@link CANARY}; matches no mask pattern. */
  key: string;
}

/**
 * Builds a one-service Compose file.
 * @param body Lines of the service, below its image.
 * @returns The file's text.
 */
const compose = (body: string): string => `services:\n  api:\n    image: x\n${body}`;

/**
 * Builds a Deployment with one container.
 * @param body Lines of the container, below its name.
 * @returns The manifest's text.
 */
const deployment = (body: string): string =>
  `kind: Deployment\nmetadata: {name: web}\nspec:\n  template:\n    spec:\n      containers:\n        - name: app\n${body}`;

/**
 * Builds a launch.json with one configuration named `run`.
 * @param config The configuration's fields.
 * @returns The file's text.
 */
const launch = (config: object): string => JSON.stringify({ configurations: [{ name: 'run', request: 'launch', ...config }] });

/**
 * Selects the `api` service with the project env file named after the word.
 * @param word The word.
 * @returns The selection.
 */
const envFile = (word: string): Selection => ({ profile: 'api', environment: `.env.${word}` });

/** Every ecosystem, and each separate path by which its provider turns a file into values. */
const CASES: Case[] = [
  {
    ecosystem: 'dotnet', via: 'appsettings.{env}.json', key: 'Url',
    files: (w) => ({ 'App.csproj': '<Project/>', 'appsettings.json': '{}', [`appsettings.${w}.json`]: `{"Url":"${CANARY}"}` }),
    provider: (fs) => new DotnetProvider({
      fs, osEnv: {}, platform: 'linux', homeDir: '/home', jsonLayers: DEFAULT_JSON_LAYERS,
      settings: { switchMappings: {}, hostEnvVars: true, userSecrets: true, diagnostics: [] },
    }),
    selection: (environment) => ({ environment }),
  },
  ...([
    ['.env.{env}', (w) => ({ [`.env.${w}`]: `URL=${CANARY}\n` }), (environment) => ({ environment })],
    ['launch envFile in a folder', (w) => ({
      '.vscode/launch.json': launch({ type: 'debugpy', envFile: `\${workspaceFolder}/${w}/app.env` }), [`${w}/app.env`]: `URL=${CANARY}\n`,
    }), () => ({ profile: 'run', environment: 'development' })],
  ] satisfies [string, Case['files'], Case['selection']][]).map(([via, files, selection]): Case => ({
    ecosystem: 'python', via, files, selection, key: 'URL',
    provider: (fs) => new PythonProvider({
      fs, osEnv: {}, workspaceRoot: DIR, envFiles: DEFAULT_ENV_FILES, fileOverridesOs: false, envPrefixes: [], nestedDelimiter: '__',
      environmentVariables: DEFAULT_ENV_NAME_VARIABLES,
    }),
  })),
  {
    ecosystem: 'node', via: '.env.{env}', key: 'URL',
    files: (w) => ({ 'package.json': '{"devDependencies":{"vite":"5"}}', '.env': '', [`.env.${w}`]: `URL=${CANARY}\n` }),
    provider: (fs) => new NodeProvider({ fs, osEnv: {}, framework: 'auto' }),
    selection: (environment) => ({ environment }),
  },
  ...([
    ['env_file', (w) => ({ 'compose.yaml': compose(`    env_file: [${w}s.env]\n`), [`${w}s.env`]: `URL=${CANARY}\n` })],
    ['environment of a compose file', (w) => ({ 'compose.yaml': compose(''), [`compose.${w}.yaml`]: compose(`    environment: {URL: ${CANARY}}\n`) })],
    ['substitution from the project env file', (w) => ({ 'compose.yaml': compose('    environment: {URL: "${CONN}"}\n'), [`.env.${w}`]: `CONN=${CANARY}\n` }), envFile],
    ['a chain of variables in the project env file', (w) => ({
      'compose.yaml': compose('    environment: {URL: "${B}"}\n'), [`.env.${w}`]: `A=${CANARY}\nB=\${A}\n`,
    }), envFile],
    ['a value-less variable taken from the project env file', (w) => ({ 'compose.yaml': compose('    environment: [URL]\n'), [`.env.${w}`]: `URL=${CANARY}\n` }), envFile],
    ['an env_file that substitutes from the project env file', (w) => ({
      'compose.yaml': compose('    env_file: [app.env]\n'), 'app.env': 'URL=${CONN}\n', [`.env.${w}`]: `CONN=${CANARY}\n`,
    }), envFile],
  ] satisfies [string, Case['files'], Case['selection']?][]).map(([via, files, selection]): Case => ({
    ecosystem: 'compose', via, files, key: 'URL',
    provider: (fs) => new ComposeProvider({
      fs, osEnv: {}, platform: 'linux',
      // Only this case has extra compose files; a missing one is an error.
      files: via === 'environment of a compose file' ? ['compose.yaml', 'compose.secret.yaml', 'compose.public.yaml'] : [],
    }),
    selection: selection ?? (() => ({ profile: 'api', environment: '.env' })),
  })),
  {
    ecosystem: 'helm', via: 'values file', key: 'url',
    files: (w) => ({ 'Chart.yaml': 'name: c\n', 'values.yaml': '{}\n', [`values-${w}.yaml`]: `url: ${CANARY}\n` }),
    provider: (fs) => new HelmProvider({ fs, valueFiles: [], set: [] }),
    selection: (w) => ({ environment: `values-${w}.yaml` }),
  },
  ...([
    ['envFrom ConfigMap', '          envFrom:\n            - configMapRef: {name: c}\n'],
    ['configMapKeyRef', '          env:\n            - {name: URL, valueFrom: {configMapKeyRef: {name: c, key: URL}}}\n'],
  ]).map(([via, container]): Case => ({
    ecosystem: 'kubernetes', via, key: 'URL',
    files: (w) => ({ 'web.yaml': deployment(container), [`${w}.yaml`]: `kind: ConfigMap\nmetadata: {name: c}\ndata: {URL: ${CANARY}}\n` }),
    provider: (fs) => new KubernetesProvider({ fs }),
    selection: () => ({ profile: 'Deployment/web › app', environment: 'manifests' }),
  })),
  {
    ecosystem: 'laravel', via: '.env.{APP_ENV}', key: 'URL',
    files: (w) => ({ artisan: '', '.env': '', [`.env.${w}`]: `URL=${CANARY}\n` }),
    provider: (fs) => new LaravelProvider({ fs, osEnv: {} }),
    selection: (environment) => ({ environment }),
  },
  {
    ecosystem: 'rails', via: '.env.{env}', key: 'URL',
    files: (w) => ({ Gemfile: "gem 'dotenv-rails'\n", [`.env.${w}`]: `URL=${CANARY}\n` }),
    provider: (fs) => new RailsProvider({ fs, osEnv: {} }),
    selection: (environment) => ({ environment }),
  },
  ...([
    ['config overlay', (w) => ({ [`config.${w}.yaml`]: `url: ${CANARY}\n` }), (environment) => ({ environment })],
    ['launch envFile', (w) => ({
      '.vscode/launch.json': launch({ type: 'go', envFile: `\${workspaceFolder}/${w}s.env` }), [`${w}s.env`]: `URL=${CANARY}\n`,
    }), () => ({ profile: 'run', environment: NO_OVERLAY })],
  ] satisfies [string, Case['files'], Case['selection']][]).map(([via, files, selection]): Case => ({
    ecosystem: 'go', via, files: (w) => ({ 'go.mod': '', 'config.yaml': 'url: base\n', ...files(w) }), selection, key: 'url',
    provider: (fs) => new ViperProvider({ fs, osEnv: {}, settings: { ...DEFAULT_VIPER_SETTINGS }, workspaceRoot: DIR }),
  })),
  {
    ecosystem: 'rust', via: 'config/{run mode}', key: 'url',
    files: (w) => ({ 'Cargo.toml': '', 'config/default.toml': 'a = 1\n', [`config/${w}.toml`]: `url = "${CANARY}"\n` }),
    provider: (fs) => new ConfigRsProvider({ fs, osEnv: {}, settings: { ...DEFAULT_CONFIG_RS_SETTINGS } }),
    selection: (environment) => ({ environment }),
  },
  ...([
    ['application-{profile}.yml', (w) => ({ [`src/main/resources/application-${w}.yml`]: `url: ${CANARY}\n` }), (environment) => ({ environment })],
    ['launch envFile in a folder', (w) => ({
      'src/main/resources/application.yml': 'url: base\n', '.vscode/launch.json': launch({ type: 'java', mainClass: 'A', envFile: `\${workspaceFolder}/${w}/app.env` }),
      [`${w}/app.env`]: `URL=${CANARY}\n`,
    }), () => ({ profile: 'run', environment: 'default' })],
  ] satisfies [string, Case['files'], Case['selection']][]).map(([via, files, selection]): Case => ({
    ecosystem: 'spring', via, files: (w) => ({ 'pom.xml': '<project/>', ...files(w) }), selection, key: 'url',
    provider: (fs) => new SpringProvider({ fs, osEnv: {}, workspaceFolder: DIR }),
  })),
];

/**
 * Finds a node by key path, ignoring case.
 * @param node Node to search from.
 * @param key Key path.
 * @returns The node, or undefined when the tree has none.
 */
function find(node: ViewNode, key: string): ViewNode | undefined {
  return node.path.toLowerCase() === key.toLowerCase() ? node : node.children.map((c) => find(c, key)).find((n) => n !== undefined);
}

/**
 * Renders a project in a panel session that masks nothing by key, so only the file's name can mask a value.
 * @param provider The provider.
 * @param selection What to show.
 * @param dir The project folder.
 * @returns The state the webview would receive.
 */
async function render(provider: ConfigProvider, selection: Selection, dir = DIR): Promise<ViewState> {
  const project: ProjectInfo = { id: 'p', name: 'p', dir, projectFile: path.join(dir, 'compose.yaml'), kind: 'x' };
  const session = new PanelSession(project, [project], { createProvider: () => provider, maskPatterns: () => [] });
  await session.render();
  await session.select({ type: 'select', profile: selection.profile ?? null, environment: selection.environment }, () => false);
  return (await session.render()).state;
}

/**
 * Builds a file system from paths relative to a folder.
 * @param files The files.
 * @param dir The folder.
 * @returns The file system.
 */
const fsIn = (files: Record<string, string>, dir = DIR): FileSystem =>
  memoryFs(Object.fromEntries(Object.entries(files).map(([name, text]) => [path.join(dir, name), text])), { listDirs: true });

describe('secret-named files', () => {
  /**
   * Validates the README's promise that a file named `*secret*` is masked, for every way an ecosystem reads a
   * file. Expected: the key is masked and its value is nowhere in the state sent to the webview.
   */
  it.each(CASES)('$ecosystem masks $via', async (c) => {
    const state = await render(c.provider(fsIn(c.files('secret'))), c.selection('secret'));
    expect(find(state.root, c.key)).toMatchObject({ masked: true, value: null });
    expect(JSON.stringify(state)).not.toContain(CANARY);
  });

  /** Validates that the cases above fail for the right reason. Expected: the same value is shown from a harmless file. */
  it.each(CASES)('$ecosystem shows $via when the name is harmless', async (c) => {
    const state = await render(c.provider(fsIn(c.files('public'))), c.selection('public'));
    expect(find(state.root, c.key)).toMatchObject({ masked: false, value: CANARY });
  });

  /**
   * Validates that Compose masks no more than it must. Expected: with a secret-named project env file, a literal
   * value and a variable the OS overrides stay visible.
   */
  it('compose shows values that do not come from the secret-named env file', async () => {
    const fs = fsIn({ 'compose.yaml': compose('    environment: {LITERAL: plain, FROM_OS: "${CONN}"}\n'), '.env.secret': 'CONN=file\n' });
    const state = await render(new ComposeProvider({ fs, osEnv: { CONN: 'os' }, platform: 'linux', files: [] }), envFile('secret'));
    expect(find(state.root, 'LITERAL')).toMatchObject({ masked: false, value: 'plain' });
    expect(find(state.root, 'FROM_OS')).toMatchObject({ masked: false, value: 'os' });
  });

  /** Validates that a new ecosystem cannot be added without a case here. Expected: every ecosystem folder has one. */
  it('covers every ecosystem', () => {
    const src = path.join(__dirname, '../../src');
    const ecosystems = readdirSync(src).filter((name) => existsSync(path.join(src, name, 'ecosystem.ts')));
    expect([...new Set(CASES.map((c) => c.ecosystem))].sort()).toEqual(ecosystems.sort());
  });

  /**
   * Validates that only the path below the project counts. Expected: a project checked out under a folder named
   * `secret-client` shows its ordinary files.
   */
  it('ignores the folders above the project', async () => {
    const dir = path.resolve('/secret-client/p');
    const state = await render(new RailsProvider({ fs: fsIn({ Gemfile: "gem 'dotenv-rails'\n", '.env': `URL=${CANARY}\n` }, dir), osEnv: {} }), { environment: 'development' }, dir);
    expect(find(state.root, 'URL')).toMatchObject({ masked: false, value: CANARY });
  });

  /**
   * Validates the user's opt-out, and that only the user has it. Expected: a custom layer on a secret-named file
   * is masked by default and shown with `sensitive: false`.
   */
  it.each([[undefined, true], [false, false], [true, true]])('custom layer with sensitive %s is masked: %s', async (sensitive, masked) => {
    const fs = fsIn({ Gemfile: '', 'secrets.json': `{"Url":"${CANARY}"}` });
    const provider = withCustomLayers(new RailsProvider({ fs, osEnv: {} }), {
      fs, setting: () => [{ path: 'secrets.json', ...(sensitive === undefined ? {} : { sensitive }) }], workspaceFolder: () => DIR,
    });
    const state = await render(provider, { environment: 'development' });
    expect(find(state.root, 'Url')).toMatchObject({ masked, value: masked ? null : CANARY });
  });
});
