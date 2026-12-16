import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ExtensionApi } from '../../src/extension';
import type { ViewState } from '../../src/panel/messages';

/** Absolute path of the fixtures folder (the test workspace root). */
const FIXTURES = vscode.workspace.workspaceFolders![0].uri.fsPath;

/** Temp copies of two fixtures (match the gitignored `test/fixtures/.tmp-*` pattern). */
const PYTHON = path.join(FIXTURES, '.tmp-PyApp-gaps');
const DOTNET = path.join(FIXTURES, '.tmp-WebApp-gaps');

/**
 * Polls until a check passes.
 * @param check Returns true once the awaited condition holds.
 * @param what Names the condition in the error.
 */
async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out waiting for: ${what}`);
}

/**
 * Validates the gap report end to end in the real extension host: declared, blank and single-environment keys
 * are listed without values, a source opens, and filling a gap removes it from the open report.
 */
describe('Gap report (integration)', () => {
  let api: ExtensionApi;

  /** The current panel state. */
  const state = (): ViewState => api.getPanelState()!;

  /** Lists the keys of one kind in the open report. */
  const keys = (kind: string): string[] => (state().gaps?.rows ?? []).filter((r) => r.kind === kind).map((r) => r.path);

  before(async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON?.name === 'effective-config');
    assert.ok(ext, 'extension effective-config is loaded');
    api = (await ext.activate()) as ExtensionApi;
    fs.cpSync(path.join(FIXTURES, 'PyApp'), PYTHON, { recursive: true });
    fs.appendFileSync(path.join(PYTHON, '.env.production'), '\nPROD_SECRET=prod-only-secret\n');
    fs.cpSync(path.join(FIXTURES, 'WebApp'), DOTNET, { recursive: true });
    fs.writeFileSync(path.join(DOTNET, 'appsettings.json'), '{ "Api": { "Key": "", "Url": "" } }');
    fs.writeFileSync(path.join(DOTNET, 'appsettings.Development.json'), '{ "Api": { "Url": "https://dev.example.test" } }');
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    for (const dir of [PYTHON, DOTNET]) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
  });

  it('lists a key missing from .env and a key only production has — without values', async () => {
    await vscode.commands.executeCommand('effectiveConfig.show', vscode.Uri.file(path.join(PYTHON, '.env')));
    await waitFor(() => api.getPanelState()?.projectId === path.join(PYTHON, 'pyproject.toml'), 'the PyApp panel');
    await api.sendMessage({ type: 'select', profile: null, environment: 'development' });
    assert.strictEqual(state().gaps, undefined);
    await api.sendMessage({ type: 'gaps', open: true });
    assert.deepStrictEqual(keys('missing'), ['API_TOKEN']);
    const only = state().gaps?.rows.find((r) => r.path === 'PROD_SECRET');
    assert.deepStrictEqual([only?.kind, only?.environment], ['single', 'production']);
    assert.ok(!JSON.stringify(state()).includes('prod-only-secret'));
  });

  it('opens the declaring line and drops the key once it is set', async () => {
    const id = state().gaps?.rows.find((r) => r.path === 'API_TOKEN')?.locationId;
    assert.ok(id, 'the gap has a source');
    await api.sendMessage({ type: 'openSource', locationId: id });
    const editor = vscode.window.activeTextEditor!;
    assert.strictEqual(path.basename(editor.document.uri.fsPath), '.env.example');
    assert.ok(editor.document.lineAt(editor.selection.active.line).text.startsWith('API_TOKEN'));
    fs.appendFileSync(path.join(PYTHON, '.env'), '\nAPI_TOKEN=set\n');
    await waitFor(() => keys('missing').length === 0, 'the filled gap to disappear');
  });

  it('lists a .NET placeholder that is still blank, not one the environment fills', async () => {
    await vscode.commands.executeCommand('effectiveConfig.show', vscode.Uri.file(path.join(DOTNET, 'appsettings.json')));
    await waitFor(() => api.getPanelState()?.projectId.startsWith(DOTNET) === true, 'the WebApp panel');
    await api.sendMessage({ type: 'select', profile: null, environment: 'Development' });
    await api.sendMessage({ type: 'gaps', open: true });
    assert.deepStrictEqual(keys('blank'), ['Api:Key']);
    await api.sendMessage({ type: 'gaps', open: false });
    assert.strictEqual(state().gaps, undefined);
  });
});
