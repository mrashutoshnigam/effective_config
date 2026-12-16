import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ExtensionApi } from '../../src/extension';
import type { ViewState } from '../../src/panel/messages';

/** Absolute path of the fixtures folder (the test workspace root). */
const FIXTURES = vscode.workspace.workspaceFolders![0].uri.fsPath;

/** Temp copy of the PyApp fixture (matches the gitignored `test/fixtures/.tmp-*` pattern). */
const APP = path.join(FIXTURES, '.tmp-PyApp-export-refresh');

/** A file no provider reads or watches. */
const EXTRA = path.join(APP, 'conf', 'extra.ini');

/**
 * Waits for a number of milliseconds.
 * @param ms Milliseconds to wait.
 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Validates the `export`, `refresh` and `watch` settings end to end in the real extension host. Expected: an
 * extra glob makes an otherwise ignored file refresh the panel, the refresh waits for the configured delay,
 * Enter in the Export quick pick exports the default format, and an invalid value shows a warning.
 */
describe('Export and refresh settings (integration)', () => {
  let api: ExtensionApi;
  const vscodeDirExisted = fs.existsSync(path.join(FIXTURES, '.vscode'));

  /**
   * Sets one `effectiveConfig` workspace setting.
   * @param key Setting key relative to the section.
   * @param value New value; undefined clears it.
   */
  const set = (key: string, value: unknown): Thenable<void> =>
    vscode.workspace.getConfiguration('effectiveConfig').update(key, value, vscode.ConfigurationTarget.Workspace);

  /**
   * Polls until the panel was rendered again; every render posts a new state object.
   * @param previous The state before the awaited render.
   * @param poke Called before each poll round, e.g. to change a file again.
   * @returns The new state.
   */
  async function nextState(previous: ViewState | undefined, poke: () => void = () => undefined): Promise<ViewState> {
    for (let round = 0; round < 10; round++) {
      poke();
      for (let i = 0; i < 20; i++) {
        const state = api.getPanelState();
        if (state && state !== previous) {
          return state;
        }
        await delay(50);
      }
    }
    throw new Error('the panel was not rendered again');
  }

  /**
   * Sets a setting and waits for the render it causes, so the new value and watchers are in effect.
   * @param key Setting key relative to the section.
   * @param value New value.
   * @returns The state after the change.
   */
  async function setAndRender(key: string, value: unknown): Promise<ViewState> {
    const before = api.getPanelState();
    await set(key, value);
    await nextState(before);
    await delay(500);
    return api.getPanelState()!;
  }

  before(async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON?.name === 'effective-config');
    assert.ok(ext, 'extension effective-config is loaded');
    api = (await ext.activate()) as ExtensionApi;
    fs.cpSync(path.join(FIXTURES, 'PyApp'), APP, { recursive: true });
    fs.mkdirSync(path.dirname(EXTRA));
    fs.writeFileSync(EXTRA, '0');
    // The created files are reported a moment later; a panel opened before that would refresh once more.
    await delay(1000);
    await vscode.commands.executeCommand('effectiveConfig.show', vscode.Uri.file(path.join(APP, '.env')));
    for (let i = 0; i < 100 && api.getPanelState()?.projectId !== path.join(APP, 'pyproject.toml'); i++) {
      await delay(100);
    }
    assert.strictEqual(api.getPanelState()?.projectId, path.join(APP, 'pyproject.toml'));
  });

  afterEach(async () => {
    for (const key of ['watch.extraGlobs', 'refresh.debounceMs', 'export.defaultFormat']) {
      await set(key, undefined);
    }
    await delay(500);
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await delay(500);
    fs.rmSync(APP, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    if (!vscodeDirExisted) {
      fs.rmSync(path.join(FIXTURES, '.vscode'), { recursive: true, force: true });
    }
  });

  it('watch.extraGlobs — an extra file refreshes the panel only once a glob covers it', async () => {
    const before = api.getPanelState();
    fs.writeFileSync(EXTRA, '1');
    await delay(1500);
    assert.strictEqual(api.getPanelState(), before, 'an uncovered file does not refresh the panel');
    const covered = await setAndRender('watch.extraGlobs', ['conf/**/*.ini']);
    await nextState(covered, () => fs.appendFileSync(EXTRA, '2'));
  });

  it('refresh.debounceMs — the refresh waits for the configured delay', async () => {
    const covered = await setAndRender('watch.extraGlobs', ['conf/**/*.ini']);
    await nextState(covered, () => fs.appendFileSync(EXTRA, '3'));
    const before = await setAndRender('refresh.debounceMs', 2000);
    const start = Date.now();
    fs.appendFileSync(EXTRA, '4');
    await nextState(before);
    const elapsed = Date.now() - start;
    assert.ok(elapsed >= 1900, `refreshed after ${elapsed} ms, expected about 2000`);
  });

  it('export.defaultFormat — accepting the first quick pick entry exports that format, masked', async () => {
    await setAndRender('export.defaultFormat', 'env');
    const exported = api.sendMessage({ type: 'exportMenu' });
    const isExport = (): boolean => vscode.window.activeTextEditor?.document.isUntitled === true;
    for (let i = 0; i < 50 && !isExport(); i++) {
      await delay(200);
      await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
    }
    assert.ok(isExport(), 'an untitled document opened');
    await exported;
    const document = vscode.window.activeTextEditor!.document;
    const text = document.getText();
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    assert.strictEqual(document.languageId, 'properties');
    assert.match(text, /^DB_HOST=/m);
    assert.match(text, /^DB_PASSWORD=\*\*\*$/m);
  });

  it('invalid value — the panel warns, naming the setting', async () => {
    const state = await setAndRender('refresh.debounceMs', -5);
    const warnings = state.diagnostics.filter((d) => d.message.includes('effectiveConfig.refresh.debounceMs'));
    assert.deepStrictEqual(warnings.map((d) => d.severity), ['warning']);
  });
});
