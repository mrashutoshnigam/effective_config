import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { userSecretsPath } from '../../src/dotnet/userSecrets';
import type { ExtensionApi } from '../../src/extension';
import type { ViewNode, ViewState } from '../../src/panel/messages';

/** Absolute path of the fixtures folder (the test workspace root). */
const FIXTURES = vscode.workspace.workspaceFolders![0].uri.fsPath;

/** Project whose `UserSecretsId` is only in the `Directory.Build.props` above it. */
const PROJECT_ID = path.join(FIXTURES, 'SharedProps', 'Api', 'SharedPropsApi.csproj');

/** Environment variables that locate the user secrets folder, redirected to a temp folder during the suite. */
const HOME_VARIABLES = ['APPDATA', 'HOME'];

/**
 * Finds a node anywhere in the tree by its full key path.
 * @param node Subtree root.
 * @param keyPath Full `:`-separated path.
 * @returns The node, or undefined.
 */
function find(node: ViewNode, keyPath: string): ViewNode | undefined {
  return node.path === keyPath ? node : node.children.map((c) => find(c, keyPath)).find((n) => n !== undefined);
}

/**
 * Validates issue #15 end to end in the real extension host: a shared `UserSecretsId`, switch mappings, host
 * variables without their prefix, and the toggles. The panel re-renders by itself when a setting changes.
 */
describe('.NET gaps (integration)', () => {
  let api: ExtensionApi;
  let home: string;
  const savedEnv = new Map(HOME_VARIABLES.map((name) => [name, process.env[name]]));
  const vscodeDirExisted = fs.existsSync(path.join(FIXTURES, '.vscode'));

  /**
   * Sets one `effectiveConfig.dotnet` workspace setting.
   * @param key Setting key relative to `effectiveConfig.dotnet`.
   * @param value New value; undefined clears it.
   */
  const set = (key: string, value: unknown): Thenable<void> =>
    vscode.workspace.getConfiguration('effectiveConfig.dotnet').update(key, value, vscode.ConfigurationTarget.Workspace);

  /**
   * Waits until the panel shows the project in the expected state.
   * @param what Description used in the timeout error.
   * @param ready Tells whether the state is the expected one.
   * @returns The state.
   */
  const waitFor = async (what: string, ready: (state: ViewState) => boolean): Promise<ViewState> => {
    const deadline = Date.now() + 10000;
    for (;;) {
      const state = api.getPanelState();
      if (state?.projectId === PROJECT_ID && ready(state)) {
        return state;
      }
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for: ${what}; last project was ${state?.projectId}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  /**
   * Returns the label of the layer that wins a key.
   * @param state Panel state.
   * @param key Full key path.
   * @returns The label, or undefined when the key is not shown.
   */
  const winner = (state: ViewState, key: string): string | undefined => find(state.root, key)?.winner?.layerLabel;

  before(async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON?.name === 'effective-config');
    assert.ok(ext, 'extension effective-config is loaded');
    api = (await ext.activate()) as ExtensionApi;
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'effective-config-'));
    HOME_VARIABLES.forEach((name) => (process.env[name] = home));
    const secrets = userSecretsPath('effective-config-SharedPropsApi', process.platform, { APPDATA: home }, home);
    fs.mkdirSync(path.dirname(secrets), { recursive: true });
    fs.writeFileSync(secrets, '{ "Greeting": "from secrets" }');
  });

  beforeEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('effectiveConfig.show', vscode.Uri.file(PROJECT_ID));
  });

  afterEach(async () => {
    for (const key of ['switchMappings', 'hostEnvVars', 'userSecrets']) {
      await set(key, undefined);
    }
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    for (const [name, value] of savedEnv) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    if (!vscodeDirExisted) {
      fs.rmSync(path.join(FIXTURES, '.vscode'), { recursive: true, force: true });
    }
  });

  /** Expected: the secrets file of the shared id wins over appsettings.json; turning user secrets off gives the file value back. */
  it('loads user secrets through Directory.Build.props until they are turned off', async () => {
    await waitFor('Greeting from user secrets', (s) => winner(s, 'Greeting') === 'User Secrets');
    await set('userSecrets', false);
    const off = await waitFor('Greeting from appsettings.json', (s) => winner(s, 'Greeting') === 'appsettings.json');
    assert.strictEqual(find(off.root, 'Greeting')?.value, 'from appsettings');
  });

  /** Expected: `-g` is unsupported without a mapping and sets `Greeting` from the command line with one. */
  it('applies switch mappings to the launch profile arguments', async () => {
    await waitFor('warning about -g', (s) => s.diagnostics.some((d) => d.message.startsWith('unsupported argument form')));
    await set('switchMappings', { '-g': 'Greeting' });
    const mapped = await waitFor('Greeting from the command line', (s) => winner(s, 'Greeting') === 'Command line (SharedPropsApi)');
    assert.deepStrictEqual(mapped.diagnostics.filter((d) => d.message.startsWith('unsupported argument form')), []);
  });

  /** Expected: `ASPNETCORE_URLS` of the launch profile also shows as `URLS`, and no longer does when turned off. */
  it('shows host variables without their prefix until they are turned off', async () => {
    const on = await waitFor('URLS from the host layer', (s) => winner(s, 'URLS') === 'Environment (host, prefix removed)');
    assert.strictEqual(find(on.root, 'URLS')?.value, 'http://localhost:5010');
    await set('hostEnvVars', false);
    const off = await waitFor('no URLS', (s) => find(s.root, 'URLS') === undefined);
    assert.ok(find(off.root, 'ASPNETCORE_URLS'), 'the prefixed variable stays');
  });
});
