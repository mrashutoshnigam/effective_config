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
 * Finds a node by its `:`-separated path below a root.
 * @param root The root node.
 * @param keyPath Path of segments joined with `:`.
 * @returns The node, or undefined.
 */
function node(root: ViewNode, keyPath: string): ViewNode | undefined {
  let current: ViewNode | undefined = root;
  for (const segment of keyPath.split(':')) {
    current = current?.children.find((c) => c.segment === segment);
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

describe('Helm and Kubernetes projects (integration)', () => {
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
   * Acceptance: the HelmChart fixture shows the merged values with provenance, and the array-replace
   * rule. Expected: a `helm` project preselecting `values.yaml`; then `values-prod.yaml` overrides
   * `replicaCount` with the default in its chain, replaces the two tolerations with one, deletes
   * `ingress` through `null`, raises the replace info, and `image.tag` opens in `values-prod.yaml`.
   */
  it('HelmChart — values overlay with list replace, null deletion and click-through', async () => {
    const projectId = fixture('HelmChart/Chart.yaml');
    await vscode.commands.executeCommand('effectiveConfig.show', vscode.Uri.file(projectId));
    const s = await waitForState(api, (st) => st.projectId === projectId);
    assert.strictEqual(s.projects.find((p) => p.id === s.projectId)?.kind, 'helm');
    assert.strictEqual(s.label, 'Simulated — helm install (values.yaml, -f files, --set; lists replace, maps merge)');
    assert.deepStrictEqual(s.environments, ['values.yaml', 'values-prod.yaml']);
    assert.strictEqual(s.environment, 'values.yaml');
    assert.strictEqual(node(s.root, 'tolerations')?.children.length, 2);
    assert.strictEqual(node(s.root, 'ingress:enabled')?.value, 'false');

    await api.sendMessage({ type: 'select', environment: 'values-prod.yaml' });
    const prod = await waitForState(api, (st) => st.projectId === projectId && st.environment === 'values-prod.yaml');
    const replicas = node(prod.root, 'replicaCount')!;
    assert.strictEqual(replicas.value, '3');
    assert.strictEqual(replicas.winner?.layerLabel, 'values-prod.yaml');
    assert.deepStrictEqual(replicas.overridden.map((o) => o.layerLabel), ['values.yaml']);
    assert.strictEqual(node(prod.root, 'image:repository')?.value, 'nginx');
    const tolerations = node(prod.root, 'tolerations')!;
    assert.strictEqual(tolerations.children.length, 1);
    // `key` matches the default `*Key*` mask pattern, so the value itself is hidden; check its source.
    assert.strictEqual(node(prod.root, 'tolerations:0:key')?.winner?.layerLabel, 'values-prod.yaml');
    assert.deepStrictEqual(node(prod.root, 'tolerations:0:key')?.overridden, []);
    assert.strictEqual(node(prod.root, 'ingress'), undefined);
    assert.ok(prod.diagnostics.some((d) => d.severity === 'info' && d.message.startsWith('tolerations in values-prod.yaml replaces the value from values.yaml')));

    await api.sendMessage({ type: 'openSource', locationId: node(prod.root, 'image:tag')!.winner!.locationId! });
    assert.strictEqual(vscode.window.activeTextEditor?.document.uri.fsPath.toLowerCase(), fixture('HelmChart/values-prod.yaml').toLowerCase());
  });

  /**
   * Acceptance: the K8sApp fixture shows the env the `app` container receives. Expected: a `kubernetes`
   * project with one profile per container; LOG_LEVEL from `env` over the ConfigMap; Secret values under
   * the `DB_` prefix masked, and DATABASE_URL built from them masked too; the fieldRef placeholder; the
   * sidecar shows only its own variable.
   */
  it('K8sApp — env over envFrom, masked Secret values and container switch', async () => {
    const projectId = fixture('K8sApp/deployment.yaml');
    await vscode.commands.executeCommand('effectiveConfig.show', vscode.Uri.file(projectId));
    const s = await waitForState(api, (st) => st.projectId === projectId);
    assert.strictEqual(s.projects.find((p) => p.id === s.projectId)?.kind, 'kubernetes');
    assert.deepStrictEqual(s.profiles, ['Deployment/web › app', 'Deployment/web › sidecar']);
    assert.strictEqual(s.profile, 'Deployment/web › app');

    const log = node(s.root, 'LOG_LEVEL')!;
    assert.strictEqual(log.value, 'debug');
    assert.strictEqual(log.winner?.layerLabel, 'env');
    assert.deepStrictEqual(log.overridden.map((o) => o.layerLabel), ['envFrom ConfigMap/web-config']);
    assert.strictEqual(node(s.root, 'REGION')?.value, 'eu-west-1');
    assert.strictEqual(node(s.root, 'DB_PASSWORD')?.masked, true);
    assert.strictEqual(node(s.root, 'DB_HOST')?.winner?.layerLabel, 'envFrom Secret/web-db (prefix DB_)');
    assert.strictEqual(node(s.root, 'DATABASE_URL')?.masked, true);
    assert.strictEqual(node(s.root, 'POD_NAME')?.value, '<fieldRef: metadata.name>');

    await api.sendMessage({ type: 'select', profile: 'Deployment/web › sidecar' });
    const sidecar = await waitForState(api, (st) => st.projectId === projectId && st.profile === 'Deployment/web › sidecar');
    assert.strictEqual(sidecar.environment, 'manifests');
    assert.deepStrictEqual(sidecar.root.children.map((c) => [c.segment, c.value]), [['MODE', 'proxy']]);
  });
});
