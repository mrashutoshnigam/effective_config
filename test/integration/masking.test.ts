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

/** OS variable carrying a JWT; the `EC_` prefix makes the Python panel show it. */
const JWT_VAR = 'EC_BEARER';

/** A syntactically valid JWT. */
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';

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
 * Validates the masking settings end to end in the real extension host. Expected: a JWT under a harmless key
 * shows by default, is masked (value null) under `maskValueShapes: ["jwt"]`, shows again when its key is in
 * `unmaskPatterns`; `maskPatternsByEcosystem.python` masks a Python key and leaves the same key alone for .NET.
 */
describe('Masking settings (integration)', () => {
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
    process.env[JWT_VAR] = JWT;
    await set('python.envPrefixes', ['EC_']);
  });

  afterEach(async () => {
    await set('maskValueShapes', undefined);
    await set('unmaskPatterns', undefined);
    await set('maskPatternsByEcosystem', undefined);
  });

  after(async () => {
    delete process.env[JWT_VAR];
    await set('python.envPrefixes', undefined);
    if (!vscodeDirExisted) {
      fs.rmSync(path.join(FIXTURES, '.vscode'), { recursive: true, force: true });
    }
  });

  it('jwt value is shown by default — no value-shape masking unless enabled', async () => {
    const node = find((await openPyApp(api)).root, JWT_VAR);
    assert.strictEqual(node?.value, JWT);
  });

  it('maskValueShapes jwt — the value is masked and not sent to the webview', async () => {
    await set('maskValueShapes', ['jwt']);
    const node = find((await openPyApp(api)).root, JWT_VAR);
    assert.strictEqual(node?.masked, true);
    assert.strictEqual(node?.value, null);
  });

  it('unmaskPatterns — the allowlisted key is shown even under the jwt shape', async () => {
    await set('maskValueShapes', ['jwt']);
    await set('unmaskPatterns', ['ec_*']);
    const node = find((await openPyApp(api)).root, JWT_VAR);
    assert.strictEqual(node?.masked, false);
    assert.strictEqual(node?.value, JWT);
  });

  it('maskPatternsByEcosystem python — DB_HOST masked in the python panel', async () => {
    await set('maskPatternsByEcosystem', { python: ['DB_HOST'] });
    const node = find((await openPyApp(api)).root, 'DB_HOST');
    assert.strictEqual(node?.masked, true);
    assert.strictEqual(node?.value, null);
  });
});
