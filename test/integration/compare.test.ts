import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ExtensionApi } from '../../src/extension';
import type { ViewState } from '../../src/panel/messages';

/** Absolute path of the fixtures folder (the test workspace root). */
const FIXTURES = vscode.workspace.workspaceFolders![0].uri.fsPath;

/** Temp copy of the PyApp fixture (matches the gitignored `test/fixtures/.tmp-*` pattern). */
const APP = path.join(FIXTURES, '.tmp-PyApp-compare');

/** The env file only the compared environment reads. */
const PRODUCTION = path.join(APP, '.env.production');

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
 * Validates the comparison of two environments end to end in the real extension host: both selections and
 * their differences are in the panel state, secrets stay hidden, a source opens, and a change of a file only
 * the compared side reads refreshes the panel.
 */
describe('Compare environments (integration)', () => {
  let api: ExtensionApi;

  /** The current panel state. */
  const state = (): ViewState => api.getPanelState()!;

  /** Reduces the differences to `status path left right` lines for one key. */
  const row = (key: string): unknown[] | undefined => {
    const r = state().comparison?.rows.find((x) => x.path === key);
    return r && [r.status, r.masked, r.left?.value, r.right?.value];
  };

  before(async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON?.name === 'effective-config');
    assert.ok(ext, 'extension effective-config is loaded');
    api = (await ext.activate()) as ExtensionApi;
    fs.cpSync(path.join(FIXTURES, 'PyApp'), APP, { recursive: true });
    fs.appendFileSync(PRODUCTION, '\nDB_PASSWORD=prod-only-secret\nPROD_URL=https://${DB_PASSWORD}@host\nPROD_ONLY=1\n');
    await vscode.commands.executeCommand('effectiveConfig.show', vscode.Uri.file(path.join(APP, '.env')));
    await waitFor(() => api.getPanelState()?.projectId === path.join(APP, 'pyproject.toml'), 'the PyApp panel');
    await api.sendMessage({ type: 'select', profile: null, environment: 'development' });
    await api.sendMessage({ type: 'compare', target: { environment: 'production' } });
  });

  after(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    fs.rmSync(APP, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });

  it('shows both selections and the added and changed keys — equal keys are only counted', () => {
    assert.strictEqual(state().environment, 'development');
    assert.strictEqual(state().comparison?.environment, 'production');
    assert.deepStrictEqual(row('DB_HOST'), ['changed', false, 'dev-db', 'prod-db']);
    assert.deepStrictEqual(row('PROD_ONLY'), ['added', false, undefined, '1']);
    assert.strictEqual(row('APP_NAME'), undefined);
    assert.ok(state().comparison!.unchanged > 0);
  });

  it('marks a differing secret as changed without its values — also in values expanded from it', () => {
    assert.deepStrictEqual(row('DB_PASSWORD'), ['changed', true, null, null]);
    assert.deepStrictEqual(row('PROD_URL'), ['added', true, undefined, null]);
    assert.ok(!JSON.stringify(state()).includes('prod-only-secret'));
  });

  it('opens the source of the compared side', async () => {
    const id = state().comparison?.rows.find((r) => r.path === 'DB_HOST')?.right?.locationId;
    assert.ok(id, 'the compared value has a source');
    await api.sendMessage({ type: 'openSource', locationId: id });
    assert.strictEqual(vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase(), PRODUCTION.toLowerCase());
  });

  it('refreshes when a file of the compared side changes, and closes on request', async () => {
    fs.writeFileSync(PRODUCTION, 'DB_HOST=new-prod-db\n');
    await waitFor(() => row('DB_HOST')?.[3] === 'new-prod-db', 'the new production value');
    await api.sendMessage({ type: 'compare', target: null });
    assert.strictEqual(state().comparison, undefined);
  });
});
