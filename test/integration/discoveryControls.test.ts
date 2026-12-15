import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ExtensionApi } from '../../src/extension';
import type { ViewState } from '../../src/panel/messages';

/** Absolute path of the fixtures folder (the test workspace root). */
const FIXTURES = vscode.workspace.workspaceFolders![0].uri.fsPath;

/** Project id of the WebApp fixture. */
const WEB_ID = path.join(FIXTURES, 'WebApp', 'WebApp.csproj');

/**
 * Runs `effectiveConfig.show` without a file and waits for a panel state satisfying a condition.
 * With exactly one discovered project the command opens its panel without a picker.
 * @param api Extension API.
 * @param ready Tells whether the awaited state arrived (guards against the previous panel's state).
 * @returns The first state for which `ready` holds.
 */
async function showAndWait(api: ExtensionApi, ready: (state: ViewState) => boolean): Promise<ViewState> {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand('effectiveConfig.show');
  const deadline = Date.now() + 10000;
  for (;;) {
    const state = api.getPanelState();
    if (state && ready(state)) {
      return state;
    }
    if (Date.now() > deadline) {
      throw new Error(`panel did not reach the expected state; last: ${JSON.stringify(state?.projects)} ${state?.environment}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * Validates the discovery controls end to end in the real extension host. Expected: `discovery.include`
 * narrows the project list to the matching folder, `discovery.ignoredFolders` removes a listed folder's
 * projects, and `defaultEnvironment` / `defaultEnvironmentByProject` preselect an environment the project offers.
 */
describe('Discovery controls (integration)', () => {
  let api: ExtensionApi;
  const vscodeDirExisted = fs.existsSync(path.join(FIXTURES, '.vscode'));

  /**
   * Sets one `effectiveConfig` workspace setting.
   * @param key Setting key relative to the section.
   * @param value New value; undefined clears it.
   */
  const set = (key: string, value: unknown): Thenable<void> =>
    vscode.workspace.getConfiguration('effectiveConfig').update(key, value, vscode.ConfigurationTarget.Workspace);

  before(async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON?.name === 'effective-config');
    assert.ok(ext, 'extension effective-config is loaded');
    api = (await ext.activate()) as ExtensionApi;
  });

  afterEach(async () => {
    for (const key of ['discovery.include', 'discovery.ignoredFolders', 'defaultEnvironment', 'defaultEnvironmentByProject']) {
      await set(key, undefined);
    }
  });

  after(async () => {
    if (!vscodeDirExisted) {
      fs.rmSync(path.join(FIXTURES, '.vscode'), { recursive: true, force: true });
    }
  });

  it('include — only the project in the matching folder is discovered', async () => {
    await set('discovery.include', ['WebApp']);
    const state = await showAndWait(api, (s) => s.projectId === WEB_ID);
    assert.deepStrictEqual(state.projects.map((p) => p.name), ['WebApp']);
  });

  it('ignoredFolders — a listed folder is skipped even when include admits it', async () => {
    await set('discovery.include', ['WebApp', 'Worker']);
    await set('discovery.ignoredFolders', ['Worker']);
    const state = await showAndWait(api, (s) => s.projectId === WEB_ID);
    assert.deepStrictEqual(state.projects.map((p) => p.name), ['WebApp']);
  });

  it('defaultEnvironment — preselects an environment the project offers', async () => {
    await set('discovery.include', ['WebApp']);
    const first = await showAndWait(api, (s) => s.projectId === WEB_ID);
    const other = first.environments.find((e) => e !== first.environment);
    assert.ok(other, 'WebApp offers a second environment');
    await set('defaultEnvironment', other);
    const state = await showAndWait(api, (s) => s.projectId === WEB_ID && s.environment === other);
    assert.strictEqual(state.environment, other);
  });

  it('defaultEnvironmentByProject — beats the global default for that project', async () => {
    await set('discovery.include', ['WebApp']);
    const first = await showAndWait(api, (s) => s.projectId === WEB_ID);
    const [a, b] = first.environments.filter((e) => e !== first.environment);
    assert.ok(a && b, 'WebApp offers two environments besides the default');
    await set('defaultEnvironment', a);
    await set('defaultEnvironmentByProject', { WebApp: b });
    const state = await showAndWait(api, (s) => s.projectId === WEB_ID && s.environment === b);
    assert.strictEqual(state.environment, b);
  });
});
