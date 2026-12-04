import { describe, it, expect } from 'vitest';
import { readManifests } from '../../src/kubernetes/manifests';

/** A Deployment with every env form, an init container and envFrom sources. */
const DEPLOYMENT = [
  'apiVersion: apps/v1',
  'kind: Deployment',
  'metadata:',
  '  name: web',
  'spec:',
  '  template:',
  '    spec:',
  '      initContainers:',
  '        - name: migrate',
  '          env:',
  '            - name: STEP',
  '              value: init',
  '      containers:',
  '        - name: app',
  '          envFrom:',
  '            - configMapRef:',
  '                name: app-config',
  '            - prefix: DB_',
  '              secretRef:',
  '                name: db',
  '                optional: true',
  '          env:',
  '            - name: LOG_LEVEL',
  '              value: debug',
  '            - name: EMPTY',
  '            - name: HOST',
  '              valueFrom:',
  '                configMapKeyRef:',
  '                  name: app-config',
  '                  key: host',
  '            - name: PASSWORD',
  '              valueFrom:',
  '                secretKeyRef:',
  '                  name: db',
  '                  key: password',
  '                  optional: true',
  '            - name: POD',
  '              valueFrom:',
  '                fieldRef:',
  '                  fieldPath: metadata.name',
  '            - name: CPU',
  '              valueFrom:',
  '                resourceFieldRef:',
  '                  resource: limits.cpu',
  '',
].join('\n');

describe('readManifests', () => {
  /**
   * Validates the container model of a Deployment. Expected: the init container then the app container,
   * each with the workload, namespace `undefined`, envFrom sources with prefix and optional flag, and
   * every env form with the location of its item.
   */
  it('reads the containers of a Deployment with every env form', () => {
    const { containers, resources, diagnostics } = readManifests(DEPLOYMENT, '/k/web.yaml');
    expect(diagnostics).toEqual([]);
    expect(resources).toEqual([]);
    expect(containers.map((c) => [c.workload, c.name, c.init, c.namespace])).toEqual([
      ['Deployment/web', 'migrate', true, undefined],
      ['Deployment/web', 'app', false, undefined],
    ]);
    const app = containers[1];
    expect(app.filePath).toBe('/k/web.yaml');
    expect(app.envFrom.map((f) => [f.ref.kind, f.ref.name, f.ref.optional, f.prefix])).toEqual([
      ['ConfigMap', 'app-config', false, ''],
      ['Secret', 'db', true, 'DB_'],
    ]);
    expect(app.env.map((e) => [e.name, e.source])).toEqual([
      ['LOG_LEVEL', { kind: 'value', value: 'debug' }],
      ['EMPTY', { kind: 'value', value: '' }],
      ['HOST', { kind: 'configMapKeyRef', name: 'app-config', key: 'host', optional: false }],
      ['PASSWORD', { kind: 'secretKeyRef', name: 'db', key: 'password', optional: true }],
      ['POD', { kind: 'fieldRef', path: 'metadata.name' }],
      ['CPU', { kind: 'resourceFieldRef', path: 'limits.cpu' }],
    ]);
    expect(app.env[0].location).toEqual({ filePath: '/k/web.yaml', line: 23, column: 21 });
    expect(app.env[2].location).toEqual({ filePath: '/k/web.yaml', line: 28, column: 24 });
  });

  /**
   * Validates where each workload kind keeps its pod spec. Expected: containers found for a Pod
   * (`spec`), a CronJob (`spec.jobTemplate.spec.template.spec`) and a StatefulSet, with the namespace
   * when set; a Service yields none.
   */
  it('finds the pod spec of every workload kind', () => {
    const text = [
      'kind: Pod\nmetadata: {name: p, namespace: ops}\nspec:\n  containers: [{name: a}]',
      'kind: CronJob\nmetadata: {name: c}\nspec:\n  jobTemplate:\n    spec:\n      template:\n        spec:\n          containers: [{name: b}]',
      'kind: StatefulSet\nmetadata: {name: s}\nspec:\n  template:\n    spec:\n      containers: [{name: d}]',
      'kind: Service\nmetadata: {name: svc}\nspec:\n  ports: [{port: 80}]',
    ].join('\n---\n');
    expect(readManifests(text, '/k/all.yaml').containers.map((c) => [c.workload, c.name, c.namespace])).toEqual([
      ['Pod/p', 'a', 'ops'],
      ['CronJob/c', 'b', undefined],
      ['StatefulSet/s', 'd', undefined],
    ]);
  });

  /**
   * Validates ConfigMap and Secret data. Expected: ConfigMap `data` as written; Secret `data` decoded
   * from base64 and `stringData` winning over `data` for the same key; each value located; namespace kept.
   */
  it('reads ConfigMap data and decodes Secret data, stringData winning', () => {
    const text = [
      'kind: ConfigMap\nmetadata: {name: app-config}\ndata:\n  host: db.local\n  port: "5432"',
      'kind: Secret\nmetadata:\n  name: db\n  namespace: prod\ndata:\n  password: aHVudGVyMg==\n  user: YWRtaW4=\nstringData:\n  user: root',
    ].join('\n---\n');
    const { resources, diagnostics } = readManifests(text, '/k/cfg.yaml');
    expect(diagnostics).toEqual([]);
    expect(resources.map((r) => [r.kind, r.name, r.namespace, [...r.data].map(([k, v]) => [k, v.value])])).toEqual([
      ['ConfigMap', 'app-config', undefined, [['host', 'db.local'], ['port', '5432']]],
      ['Secret', 'db', 'prod', [['password', 'hunter2'], ['user', 'root']]],
    ]);
    expect(resources[0].data.get('host')?.location).toEqual({ filePath: '/k/cfg.yaml', line: 3, column: 8 });
  });

  /**
   * Validates bad Secret data. Expected: an error naming the Secret and key, never the value, and the
   * key left out.
   */
  it('reports invalid base64 without quoting it', () => {
    const { resources, diagnostics } = readManifests('kind: Secret\nmetadata: {name: s}\ndata:\n  k: "not base64!"\n', '/k/s.yaml');
    expect(resources[0].data.size).toBe(0);
    expect(diagnostics).toEqual([{ severity: 'error', message: 'Secret/s: data.k is not valid base64', location: { filePath: '/k/s.yaml', line: 3, column: 5 } }]);
  });

  /**
   * Validates malformed env items. Expected: an item without a name is skipped with a warning at the
   * item; an envFrom item naming neither a ConfigMap nor a Secret is skipped with a warning.
   */
  it('warns about env items without a name and empty envFrom items', () => {
    const text = 'kind: Pod\nmetadata: {name: p}\nspec:\n  containers:\n    - name: a\n      env:\n        - value: x\n      envFrom:\n        - prefix: P_\n';
    const { containers, diagnostics } = readManifests(text, '/k/p.yaml');
    expect(containers[0].env).toEqual([]);
    expect(containers[0].envFrom).toEqual([]);
    expect(diagnostics.map((d) => [d.severity, d.message])).toEqual([
      ['warning', 'Pod/p › a: an env item has no name and is skipped'],
      ['warning', 'Pod/p › a: an envFrom item names no configMapRef or secretRef and is skipped'],
    ]);
  });

  /**
   * Validates that YAML problems surface and other YAML files are ignored. Expected: the parser's error
   * for a broken file; nothing at all for a file without Kubernetes objects or an empty one.
   */
  it('reports parse errors and ignores non-Kubernetes and empty files', () => {
    expect(readManifests('kind: "x\n', '/k/bad.yaml').diagnostics[0].severity).toBe('error');
    expect(readManifests('services:\n  web: {image: x}\n', '/k/compose.yaml')).toEqual({ containers: [], resources: [], diagnostics: [] });
    expect(readManifests('', '/k/empty.yaml')).toEqual({ containers: [], resources: [], diagnostics: [] });
  });
});
