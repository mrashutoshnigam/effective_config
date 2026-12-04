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

/**
 * Opens the panel on a project file and waits for its state.
 * @param api Extension API.
 * @param projectFile Fixture path of the project file.
 * @returns The first state of that project.
 */
async function open(api: ExtensionApi, projectFile: string): Promise<ViewState> {
  const projectId = fixture(projectFile);
  await vscode.commands.executeCommand('effectiveConfig.show', vscode.Uri.file(projectId));
  return waitForState(api, (st) => st.projectId === projectId);
}

describe('Laravel, Rails, Go and Rust projects (integration)', () => {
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
   * Acceptance: LaravelApp loads `.env` without a shell APP_ENV, with `${}` expansion and the password
   * masked; choosing `testing` loads `.env.testing` instead, so `.env`-only keys disappear.
   */
  it('LaravelApp — .env, then .env.testing instead of it', async () => {
    const s = await open(api, 'LaravelApp/artisan');
    assert.strictEqual(s.projects.find((p) => p.id === s.projectId)?.kind, 'laravel');
    assert.strictEqual(s.environment, '(unset)');
    assert.strictEqual(node(s.root, 'DB_URL')?.value, 'mysql://127.0.0.1/shop');
    assert.strictEqual(node(s.root, 'DB_PASSWORD')?.masked, true);

    await api.sendMessage({ type: 'select', environment: 'testing' });
    const testing = await waitForState(api, (st) => st.projectId === s.projectId && st.environment === 'testing');
    assert.strictEqual(node(testing.root, 'DB_HOST')?.winner?.layerLabel, '.env.testing');
    assert.strictEqual(node(testing.root, 'APP_NAME'), undefined);
  });

  /**
   * Acceptance: RailsApp in development shows `.env.development.local` winning over `.env.local`,
   * `.env.development` and `.env`; in test `.env.local` is skipped and `.env.test` wins.
   */
  it('RailsApp — dotenv-rails order and the test exception', async () => {
    const s = await open(api, 'RailsApp/config/application.rb');
    assert.strictEqual(s.projects.find((p) => p.id === s.projectId)?.kind, 'rails');
    const level = node(s.root, 'LEVEL')!;
    assert.strictEqual(level.value, 'development-local');
    assert.deepStrictEqual(level.overridden.map((o) => o.layerLabel), ['.env', '.env.development', '.env.local']);

    await api.sendMessage({ type: 'select', environment: 'test' });
    const test = await waitForState(api, (st) => st.projectId === s.projectId && st.environment === 'test');
    assert.strictEqual(node(test.root, 'LEVEL')?.value, 'test');
  });

  /**
   * Acceptance: GoViperApp with the launch profile shows the config file, the profile's env and flags;
   * the `prod` overlay replaces the tags list whole and overrides the host.
   */
  it('GoViperApp — config, overlay list replace, env and flags', async () => {
    const s = await open(api, 'GoViperApp/go.mod');
    assert.strictEqual(s.projects.find((p) => p.id === s.projectId)?.kind, 'go');
    assert.strictEqual(s.profile, 'Launch API');
    assert.strictEqual(node(s.root, 'server:port')?.value, '9090');
    assert.strictEqual(node(s.root, 'server:port')?.winner?.layerLabel, 'Flags (launch.json args)');
    assert.strictEqual(node(s.root, 'log:level')?.value, 'debug');
    assert.strictEqual(node(s.root, 'tags')?.children.length, 2);

    await api.sendMessage({ type: 'select', environment: 'prod' });
    const prod = await waitForState(api, (st) => st.projectId === s.projectId && st.environment === 'prod');
    assert.strictEqual(node(prod.root, 'server:host')?.value, 'api.example.com');
    assert.strictEqual(node(prod.root, 'tags')?.children.length, 1);
    assert.strictEqual(node(prod.root, 'tags:0')?.value, 'prod');
  });

  /**
   * Acceptance: RustConfigApp layers TOML defaults, the run mode's YAML and the local JSON; production
   * replaces the host list whole and raises the pool, and the TOML value opens at its line.
   */
  it('RustConfigApp — TOML, YAML and JSON layers with list replace and click-through', async () => {
    const s = await open(api, 'RustConfigApp/Cargo.toml');
    assert.strictEqual(s.projects.find((p) => p.id === s.projectId)?.kind, 'rust');
    assert.strictEqual(node(s.root, 'debug')?.value, 'true');
    assert.strictEqual(node(s.root, 'server:hosts')?.children.length, 2);

    await api.sendMessage({ type: 'select', environment: 'production' });
    const prod = await waitForState(api, (st) => st.projectId === s.projectId && st.environment === 'production');
    assert.strictEqual(node(prod.root, 'database:pool')?.value, '20');
    assert.strictEqual(node(prod.root, 'server:hosts')?.children.length, 1);

    await api.sendMessage({ type: 'openSource', locationId: node(prod.root, 'database:url')!.winner!.locationId! });
    const editor = vscode.window.activeTextEditor;
    assert.strictEqual(editor?.document.uri.fsPath.toLowerCase(), fixture('RustConfigApp/config/default.toml').toLowerCase());
    assert.strictEqual(editor?.selection.active.line, 3);
  });
});
