import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ExtensionApi } from '../../src/extension';
import type { ViewNode, ViewState } from '../../src/panel/messages';

/** Absolute path of the fixtures folder (the test workspace root). */
const FIXTURES = vscode.workspace.workspaceFolders![0].uri.fsPath;

/**
 * Resolves a path under the fixtures folder.
 * @param relative Path relative to `test/fixtures`.
 * @returns The absolute path.
 */
function fixture(relative: string): string {
  return path.join(FIXTURES, relative);
}

/**
 * Finds a node by its `:`-separated path below a root, matching segments case-insensitively.
 * @param root The root node.
 * @param keyPath Path of segments joined with `:`.
 * @returns The node, or undefined.
 */
function node(root: ViewNode, keyPath: string): ViewNode | undefined {
  let current: ViewNode | undefined = root;
  for (const segment of keyPath.split(':')) {
    current = current?.children.find((c) => c.segment.toLowerCase() === segment.toLowerCase());
  }
  return current;
}

/**
 * Polls until the panel state satisfies a predicate.
 * @param api Extension API.
 * @param accept Predicate the state must satisfy.
 * @returns The matching state.
 * @throws When no matching state appears within 10 s.
 */
async function waitForState(api: ExtensionApi, accept: (s: ViewState) => boolean): Promise<ViewState> {
  const deadline = Date.now() + 10000;
  for (;;) {
    const state = api.getPanelState();
    if (state && accept(state)) {
      return state;
    }
    if (Date.now() > deadline) {
      throw new Error(`no matching panel state within 10 s; last project was ${state?.projectId}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe('Custom layers (integration)', () => {
  let api: ExtensionApi;

  before(async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON?.name === 'effective-config');
    assert.ok(ext, 'extension effective-config is loaded');
    api = (await ext.activate()) as ExtensionApi;
  });

  afterEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  /**
   * Acceptance for issue #11: `config/local.yaml` added to the WebApp .NET project through
   * `effectiveConfig.layers.custom`. Expected: `Feature:Enabled` comes from the YAML file, which is on
   * top by default, so `appsettings.json` and the launch profile's command line are in its chain; a key
   * only the YAML file has is shown; the value opens `config/local.yaml`. A bad entry added next to it
   * gives a warning without hiding the layer, and clearing the setting gives the command line back.
   */
  it('WebApp — config/local.yaml merged with provenance, bad entries reported', async () => {
    const config = vscode.workspace.getConfiguration('effectiveConfig');
    const previous = config.inspect<unknown>('layers.custom')?.workspaceValue;
    const vscodeDirExisted = fs.existsSync(fixture('.vscode'));
    const projectId = fixture('WebApp/WebApp.csproj');
    try {
      await config.update('layers.custom', [{ path: 'config/local.yaml', projects: ['WebApp'] }], vscode.ConfigurationTarget.Workspace);
      await vscode.commands.executeCommand('effectiveConfig.show', vscode.Uri.file(projectId));
      const s = await waitForState(api, (st) => st.projectId === projectId && node(st.root, 'Local:Source') !== undefined);
      const enabled = node(s.root, 'Feature:Enabled')!;
      assert.strictEqual(enabled.value, 'true');
      assert.strictEqual(enabled.winner?.layerLabel, 'config/local.yaml');
      assert.deepStrictEqual(enabled.overridden.map((o) => o.layerLabel), ['appsettings.json', 'Command line (WebApp)']);
      assert.strictEqual(node(s.root, 'Local:Source')?.value, 'yaml');

      await api.sendMessage({ type: 'openSource', locationId: enabled.winner!.locationId! });
      assert.strictEqual(vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase(), fixture('WebApp/config/local.yaml').toLowerCase());

      await vscode.workspace
        .getConfiguration('effectiveConfig')
        .update('layers.custom', [{ path: 'config/local.yaml', projects: ['WebApp'] }, { path: 'settings.toml' }], vscode.ConfigurationTarget.Workspace);
      const bad = await waitForState(api, (st) => st.projectId === projectId && st.diagnostics.some((d) => d.message.startsWith('effectiveConfig.layers.custom[1]')));
      assert.strictEqual(node(bad.root, 'Local:Source')?.value, 'yaml');
      assert.ok(bad.diagnostics.some((d) => d.severity === 'warning' && d.message.includes('format cannot be inferred')));

      await vscode.workspace.getConfiguration('effectiveConfig').update('layers.custom', undefined, vscode.ConfigurationTarget.Workspace);
      const cleared = await waitForState(api, (st) => st.projectId === projectId && node(st.root, 'Local:Source') === undefined);
      assert.strictEqual(node(cleared.root, 'Feature:Enabled')?.winner?.layerLabel, 'Command line (WebApp)');
    } finally {
      await vscode.workspace.getConfiguration('effectiveConfig').update('layers.custom', previous, vscode.ConfigurationTarget.Workspace);
      if (!vscodeDirExisted) {
        fs.rmSync(fixture('.vscode'), { recursive: true, force: true });
      }
    }
  });
});
