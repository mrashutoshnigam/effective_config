import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { mergeLayers } from '../../src/engine/merge';
import { KubernetesProvider } from '../../src/kubernetes/kubernetesProvider';
import { findKubernetesProjects, isWorkloadManifest, KUBERNETES_KIND, MAX_MANIFEST_CHARS } from '../../src/kubernetes/projectDiscovery';
import type { ProjectInfo } from '../../src/provider';
import { memoryFs } from './support/memoryFs';

/** Manifest folder of the in-memory fixture. */
const DIR = path.join('/k');

/** The in-memory copy of `test/fixtures/K8sApp`. */
const FIXTURE: Record<string, string> = {
  '/k/deployment.yaml': [
    'apiVersion: apps/v1',
    'kind: Deployment',
    'metadata:',
    '  name: web',
    'spec:',
    '  template:',
    '    spec:',
    '      containers:',
    '        - name: app',
    '          envFrom:',
    '            - configMapRef: {name: web-config}',
    '          env:',
    '            - {name: LOG_LEVEL, value: debug}',
    '        - name: sidecar',
    '          env:',
    '            - {name: MODE, value: proxy}',
    '',
  ].join('\n'),
  '/k/config.yml': 'apiVersion: v1\nkind: ConfigMap\nmetadata: {name: web-config}\ndata:\n  LOG_LEVEL: info\n  REGION: eu\n',
  '/k/broken.yaml': 'kind: "x\n',
  '/k/templated.yaml': 'kind: ConfigMap\nmetadata: {name: {{ .Values.name }}}\n',
  '/k/notes.txt': 'kind: Deployment\n',
};

/** The Kubernetes project of the fixture. */
const PROJECT: ProjectInfo = { id: path.join(DIR, 'deployment.yaml'), name: 'k', dir: DIR, projectFile: path.join(DIR, 'deployment.yaml'), kind: 'kubernetes' };

/**
 * Builds a provider over the fixture.
 * @param files Files replacing or adding to the fixture.
 * @returns The provider.
 */
const make = (files: Record<string, string> = {}): KubernetesProvider => new KubernetesProvider({ fs: memoryFs({ ...FIXTURE, ...files }) });

describe('Kubernetes project discovery', () => {
  /**
   * Validates what counts as a workload manifest. Expected: a top-level workload `kind` (quoted or not,
   * any document) counts; a ConfigMap, a nested `kind:` and a templated file do not.
   */
  it.each([
    ['kind: Deployment\n', true],
    ['apiVersion: v1\n---\nkind: "CronJob"\n', true],
    ['kind: ConfigMap\n', false],
    ['spec:\n  kind: Deployment\n', false],
    ['kind: Deployment\nmetadata:\n  name: {{ .Release.Name }}\n', false],
  ])('isWorkloadManifest(%j) is %s', (text, expected) => {
    expect(isWorkloadManifest(text)).toBe(expected);
  });

  /**
   * Validates one project per folder. Expected: the folder's first workload manifest by name is the
   * project file; folders without one and oversized files give no project; projects sorted by name.
   */
  it('finds one project per folder holding a workload manifest', async () => {
    const fs = memoryFs({
      '/ws/web/b.yaml': 'kind: Deployment\n',
      '/ws/web/a.yml': 'kind: Job\n',
      '/ws/api/svc.yaml': 'kind: Service\n',
      '/ws/big/huge.yaml': `kind: Deployment\n#${'x'.repeat(MAX_MANIFEST_CHARS)}`,
      '/ws/api/pod.yaml': 'kind: Pod\n',
    });
    const paths = ['/ws/web/b.yaml', '/ws/web/a.yml', '/ws/api/svc.yaml', '/ws/big/huge.yaml', '/ws/api/pod.yaml'].map((p) => path.join(p));
    const projects = await findKubernetesProjects(paths, fs);
    expect(projects.map((p) => [p.name, p.kind, p.projectFile])).toEqual([
      ['api', KUBERNETES_KIND, path.join('/ws/api/pod.yaml')],
      ['web', KUBERNETES_KIND, path.join('/ws/web/a.yml')],
    ]);
  });
});

describe('KubernetesProvider', () => {
  /**
   * Validates the pickers. Expected: one profile per container labelled `Kind/name › container`, the
   * first preselected, a single `manifests` environment, and YAML watch globs.
   */
  it('describes containers as profiles', async () => {
    const d = await make().describe(PROJECT);
    expect(d.profiles).toEqual(['Deployment/web › app', 'Deployment/web › sidecar']);
    expect(d.environments).toEqual(['manifests']);
    expect(d.defaultSelection).toEqual({ profile: 'Deployment/web › app', environment: 'manifests' });
    expect(d.mergeLabel).toBe('Simulated — kubelet container env (envFrom in order, then env; env wins)');
    expect(d.watchGlobs).toEqual(['*.yaml', '*.yml']);
  });

  /**
   * Validates the acceptance case: env over a ConfigMap read from another file of the folder, with the
   * broken file's error, the templated file skipped with an info, and every YAML file watched.
   */
  it('builds the selected container env from the folder manifests', async () => {
    const build = await make().buildLayers(PROJECT, { profile: 'Deployment/web › app', environment: 'manifests' });
    const merged = mergeLayers(build.layers, []);
    expect(merged.map((e) => [e.key, e.value, e.winner.layerLabel])).toEqual([
      ['LOG_LEVEL', 'debug', 'env'],
      ['REGION', 'eu', 'envFrom ConfigMap/web-config'],
    ]);
    expect(build.diagnostics.map((d) => [d.severity, d.message])).toEqual([
      ['error', 'YAML parse error: MISSING_CHAR'],
      ['info', 'templated.yaml holds template syntax and is not read'],
    ]);
    expect(build.watchPaths.sort()).toEqual(['broken.yaml', 'config.yml', 'deployment.yaml', 'templated.yaml'].map((f) => path.join(DIR, f)).sort());
  });

  /**
   * Validates switching containers and a container that disappeared. Expected: the sidecar's own env;
   * an unknown container is an error with no layers.
   */
  it('builds another container and reports an unknown one', async () => {
    const sidecar = await make().buildLayers(PROJECT, { profile: 'Deployment/web › sidecar', environment: 'manifests' });
    expect(mergeLayers(sidecar.layers, []).map((e) => [e.key, e.value])).toEqual([['MODE', 'proxy']]);
    const gone = await make().buildLayers(PROJECT, { profile: 'Deployment/old › x', environment: 'manifests' });
    expect(gone.layers).toEqual([]);
    expect(gone.diagnostics).toContainEqual({ severity: 'error', message: "container 'Deployment/old › x' is not in the manifests of this folder" });
  });

  /**
   * Validates labels when containers would collide. Expected: an init container is marked `init:`, and
   * a namespaced workload names its namespace.
   */
  it('labels init containers and namespaced workloads', async () => {
    const d = await make({
      '/k/job.yaml': 'kind: Job\nmetadata: {name: web, namespace: ops}\nspec:\n  template:\n    spec:\n      initContainers: [{name: wait}]\n      containers: [{name: app}]\n',
    }).describe(PROJECT);
    expect(d.profiles).toEqual(['Deployment/web › app', 'Deployment/web › sidecar', 'Job/web › init:wait (ops)', 'Job/web › app (ops)']);
  });
});
