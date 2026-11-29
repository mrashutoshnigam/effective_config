import * as assert from 'node:assert';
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
 * Finds a direct child of a view node by its key segment.
 * @param root The parent node.
 * @param segment Key segment to find.
 * @returns The child, or undefined.
 */
function child(root: ViewNode, segment: string): ViewNode | undefined {
  return root.children.find((c) => c.segment === segment);
}

/**
 * Finds a node by walking key segments from the root.
 * @param root The root node.
 * @param segments Key segments, outermost first.
 * @returns The node, or undefined.
 */
function node(root: ViewNode, ...segments: string[]): ViewNode | undefined {
  return segments.reduce<ViewNode | undefined>((n, s) => (n ? child(n, s) : undefined), root);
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

/**
 * Validates the Spring Boot ecosystem against the `SpringApp` fixture (see its EXPECTED.md).
 */
describe('Spring Boot projects (integration)', () => {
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
   * Acceptance: opening the fixture's `application.yml` shows a `spring` project with the default
   * environment, the Spring merge label, a relaxed-bound key won by `application.properties`, and after
   * selecting `dev` the profile-specific winner. Expected: `my-app.first-name` is `props-first` from
   * `application.properties`; with `dev`, `server.port` is `8081` from the gated YAML document and
   * `feature.flag` is `file-config` from `config/application.yml`.
   */
  it('SpringApp — default environment, relaxed binding and the dev profile', async () => {
    const projectId = fixture('SpringApp/pom.xml');
    await vscode.commands.executeCommand('effectiveConfig.show', vscode.Uri.file(fixture('SpringApp/src/main/resources/application.yml')));
    const s = await waitForState(api, (st) => st.projectId === projectId);
    assert.strictEqual(s.projects.find((p) => p.id === s.projectId)?.kind, 'spring');
    assert.strictEqual(s.label, 'Simulated — Spring Boot 2.4+ default config data order');
    assert.strictEqual(s.environment, 'default');

    const first = node(s.root, 'my-app', 'first-name')!;
    assert.strictEqual(first.value, 'props-first');
    assert.strictEqual(first.winner?.layerLabel.replace(/\\/g, '/'), 'src/main/resources/application.properties');
    assert.strictEqual(node(s.root, 'server', 'port')?.value, '8080');

    // The Java configuration of test/fixtures/.vscode/launch.json is preselected; its layers sit above the files.
    assert.strictEqual(s.profile, 'SpringApp (launch)');
    const mode = node(s.root, 'launch', 'mode')!;
    assert.strictEqual(mode.value, 'cli');
    assert.strictEqual(mode.winner?.layerLabel, 'Command line (SpringApp (launch))');
    assert.strictEqual(node(s.root, 'launch', 'envonly')?.winner?.layerLabel, 'Environment (launch.json: SpringApp (launch))');
    // spring.profiles.include of the base document activates `cache` without a selection.
    assert.strictEqual(node(s.root, 'cache', 'ttl')?.value, '60');

    await api.sendMessage({ type: 'select', environment: 'dev' });
    const dev = await waitForState(api, (st) => st.environment === 'dev');
    const port = node(dev.root, 'server', 'port')!;
    assert.strictEqual(port.value, '8081');
    assert.strictEqual(port.winner?.layerLabel.replace(/\\/g, '/'), 'src/main/resources/application.yml (document 2)');
    assert.strictEqual(node(dev.root, 'feature', 'flag')?.value, 'file-config');
    assert.strictEqual(node(dev.root, 'db', 'pool')?.value, '10');
    assert.strictEqual(node(dev.root, 'launch', 'mode')?.value, 'cli');
  });
});
