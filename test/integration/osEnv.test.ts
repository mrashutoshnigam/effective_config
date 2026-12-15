import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ExtensionApi } from '../../src/extension';
import type { ViewNode, ViewState } from '../../src/panel/messages';

/** Absolute path of the fixtures folder (the test workspace root). */
const FIXTURES = vscode.workspace.workspaceFolders![0].uri.fsPath;

/** Project id of the PyApp fixture. */
const PY_ID = path.join(FIXTURES, 'PyApp', 'pyproject.toml');

/** A variable no Python rule finds relevant. */
const PROBE = 'EC_OSENV_PROBE';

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
 * Opens the PyApp panel and returns its state.
 * @param api Extension API.
 * @returns The panel state once PyApp is shown.
 */
async function openPyApp(api: ExtensionApi): Promise<ViewState> {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand('effectiveConfig.show', vscode.Uri.file(path.join(FIXTURES, 'PyApp', '.env')));
  const deadline = Date.now() + 10000;
  for (;;) {
    const state = api.getPanelState();
    if (state?.projectId === PY_ID) {
      return state;
    }
    if (Date.now() > deadline) {
      throw new Error(`PyApp panel did not open; last project was ${state?.projectId}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * Validates the `effectiveConfig.osEnv` settings end to end in the real extension host. Expected per mode:
 * `filtered` hides an unrelated variable and shows an OS override of a file key; `all` shows the unrelated
 * one; `none` drops the OS layer so the file value wins; `exclude` hides a variable `filtered` shows.
 */
describe('OS environment mode (integration)', () => {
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
    process.env[PROBE] = 'probe';
    process.env.DB_HOST = 'os-host';
  });

  afterEach(async () => {
    await set('osEnv.mode', undefined);
    await set('osEnv.exclude', undefined);
  });

  after(() => {
    delete process.env[PROBE];
    delete process.env.DB_HOST;
    if (!vscodeDirExisted) {
      fs.rmSync(path.join(FIXTURES, '.vscode'), { recursive: true, force: true });
    }
  });

  it('filtered (default) — OS override of a file key shows, an unrelated variable does not', async () => {
    const s = await openPyApp(api);
    assert.strictEqual(find(s.root, 'DB_HOST')?.winner?.layerLabel, 'Environment (OS)');
    assert.strictEqual(find(s.root, PROBE), undefined);
  });

  it('all — the unrelated variable appears with the OS layer as its source', async () => {
    await set('osEnv.mode', 'all');
    const s = await openPyApp(api);
    assert.strictEqual(find(s.root, PROBE)?.value, 'probe');
  });

  it('none — no OS layer, so the file value wins DB_HOST', async () => {
    await set('osEnv.mode', 'none');
    const s = await openPyApp(api);
    const host = find(s.root, 'DB_HOST');
    assert.ok(host, 'DB_HOST exists');
    assert.notStrictEqual(host.winner?.layerLabel, 'Environment (OS)');
    assert.notStrictEqual(host.value, 'os-host');
  });

  it('exclude — a matching variable is hidden in filtered mode', async () => {
    await set('osEnv.exclude', ['db_*']);
    const s = await openPyApp(api);
    assert.notStrictEqual(find(s.root, 'DB_HOST')?.winner?.layerLabel, 'Environment (OS)');
  });
});
