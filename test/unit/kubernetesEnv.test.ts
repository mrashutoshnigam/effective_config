import { describe, it, expect } from 'vitest';
import { mergeLayers } from '../../src/engine/merge';
import { buildContainerLayers, expandDependentVars } from '../../src/kubernetes/containerEnv';
import { readManifests, type ManifestSet } from '../../src/kubernetes/manifests';

/** ConfigMaps and Secrets the containers below refer to. */
const DATA = [
  'kind: ConfigMap\nmetadata: {name: app-config}\ndata:\n  LOG_LEVEL: info\n  HOST: db.local\n  PORT: "5432"',
  'kind: Secret\nmetadata: {name: db}\nstringData:\n  PASSWORD: hunter2\n  USER: admin',
  'kind: ConfigMap\nmetadata: {name: app-config, namespace: prod}\ndata:\n  LOG_LEVEL: warn',
].join('\n---\n');

/**
 * Reads a pod with one container and the shared data objects.
 * @param container YAML of the container mapping, indented for `containers:`.
 * @param namespace Namespace of the pod, when set.
 * @returns The manifests.
 */
const pod = (container: string, namespace?: string): ManifestSet => {
  const ns = namespace ? `, namespace: ${namespace}` : '';
  const manifests = readManifests(`kind: Pod\nmetadata: {name: p${ns}}\nspec:\n  containers:\n${container}`, '/k/pod.yaml');
  const data = readManifests(DATA, '/k/data.yaml');
  return { containers: manifests.containers, resources: data.resources, diagnostics: [] };
};

/**
 * Builds and merges the env of the pod's only container.
 * @param set The manifests.
 * @returns The build, merged values by key and merged entries.
 */
const env = (set: ManifestSet) => {
  const build = buildContainerLayers(set.containers[0], set.resources, '/k');
  const merged = mergeLayers(build.layers, ['*PASSWORD*']);
  return { build, merged, values: Object.fromEntries(merged.map((e) => [e.key, e.value])) };
};

describe('expandDependentVars', () => {
  /**
   * Validates the kubelet's `$(VAR)` rules. Expected: known variables expand and are recorded as
   * references; unknown ones stay as written; `$$` is a literal `$`, so `$$(A)` stays `$(A)`; a lone `$`
   * and an unclosed `$(` stay literal.
   */
  it.each([
    ['http://$(HOST):$(PORT)/', 'http://db.local:5432/', ['HOST', 'PORT']],
    ['$(MISSING)-x', '$(MISSING)-x', []],
    ['$$(HOST)', '$(HOST)', []],
    ['cost $5', 'cost $5', []],
    ['$(HOST', '$(HOST', []],
    ['$$$(HOST)', '$db.local', ['HOST']],
  ])('expands %s', (input, expected, refs) => {
    const vars = new Map([['HOST', 'db.local'], ['PORT', '5432']]);
    expect(expandDependentVars(input, (n) => vars.get(n))).toEqual({ value: expected, references: refs });
  });
});

describe('buildContainerLayers', () => {
  /**
   * Validates the kubelet's precedence: envFrom sources in order, then env, env winning. Expected: an
   * envFrom ConfigMap layer, then an `env` layer; LOG_LEVEL from env overrides the ConfigMap with an
   * override chain; HOST from the ConfigMap located at its data line.
   */
  it('layers envFrom under env, env winning', () => {
    const { build, merged, values } = env(pod('    - name: a\n      envFrom:\n        - configMapRef: {name: app-config}\n      env:\n        - {name: LOG_LEVEL, value: debug}\n'));
    expect(build.layers.map((l) => [l.label, l.kind, l.sensitive])).toEqual([
      ['envFrom ConfigMap/app-config', 'k8sConfigMap', false],
      ['env', 'k8sEnv', false],
    ]);
    expect(values).toEqual({ HOST: 'db.local', LOG_LEVEL: 'debug', PORT: '5432' });
    const log = merged.find((e) => e.key === 'LOG_LEVEL')!;
    expect(log.overridden.map((c) => c.layerLabel)).toEqual(['envFrom ConfigMap/app-config']);
    expect(merged.find((e) => e.key === 'HOST')?.winner.location).toEqual({ filePath: '/k/data.yaml', line: 4, column: 8 });
    expect(build.diagnostics).toEqual([]);
  });

  /**
   * Validates Secrets and prefixes. Expected: a sensitive `envFrom Secret/db (prefix DB_)` layer whose
   * keys carry the prefix, and a later envFrom source overriding an earlier one.
   */
  it('applies prefixes, masks Secrets and lets a later envFrom win', () => {
    const { build, values, merged } = env(pod([
      '    - name: a',
      '      envFrom:',
      '        - prefix: DB_',
      '          secretRef: {name: db}',
      '        - configMapRef: {name: app-config}',
      '        - prefix: DB_',
      '          configMapRef: {name: app-config}',
      '',
    ].join('\n')));
    expect(build.layers.map((l) => [l.label, l.sensitive])).toEqual([
      ['envFrom Secret/db (prefix DB_)', true],
      ['envFrom ConfigMap/app-config', false],
      ['envFrom ConfigMap/app-config (prefix DB_)', false],
    ]);
    expect(values.DB_PASSWORD).toBe('hunter2');
    expect(merged.find((e) => e.key === 'DB_PASSWORD')?.sensitive).toBe(true);
    expect(merged.find((e) => e.key === 'DB_HOST')?.winner.layerLabel).toBe('envFrom ConfigMap/app-config (prefix DB_)');
  });

  /**
   * Validates the namespace: references resolve in the pod's namespace. Expected: a pod in `prod` gets
   * that namespace's `app-config`.
   */
  it('resolves references in the pod namespace', () => {
    expect(env(pod('    - name: a\n      envFrom:\n        - configMapRef: {name: app-config}\n', 'prod')).values).toEqual({ LOG_LEVEL: 'warn' });
  });

  /**
   * Validates valueFrom and dependent variables. Expected: a configMapKeyRef value, a secretKeyRef in
   * its own sensitive `env (secretKeyRef)` layer between plain runs, a `$(VAR)` value built from earlier
   * variables (envFrom included) with references, and placeholders for fieldRef and resourceFieldRef.
   */
  it('resolves valueFrom, keeps Secret values in sensitive runs and expands $(VAR)', () => {
    const { build, values, merged } = env(pod([
      '    - name: a',
      '      envFrom:',
      '        - configMapRef: {name: app-config}',
      '      env:',
      '        - name: DB_HOST',
      '          valueFrom: {configMapKeyRef: {name: app-config, key: HOST}}',
      '        - name: DB_PASS',
      '          valueFrom: {secretKeyRef: {name: db, key: PASSWORD}}',
      '        - name: URL',
      '          value: postgres://$(DB_HOST):$(PORT)/$(DB_PASS)',
      '        - name: POD',
      '          valueFrom: {fieldRef: {fieldPath: metadata.name}}',
      '        - name: CPU',
      '          valueFrom: {resourceFieldRef: {resource: limits.cpu}}',
      '',
    ].join('\n')));
    expect(build.layers.map((l) => [l.label, l.sensitive, l.entries.map((e) => e.key)])).toEqual([
      ['envFrom ConfigMap/app-config', false, ['LOG_LEVEL', 'HOST', 'PORT']],
      ['env', false, ['DB_HOST']],
      ['env (secretKeyRef)', true, ['DB_PASS']],
      ['env', false, ['URL', 'POD', 'CPU']],
    ]);
    expect(values.URL).toBe('postgres://db.local:5432/hunter2');
    expect(merged.find((e) => e.key === 'URL')?.sensitive).toBe(true);
    expect(values.POD).toBe('<fieldRef: metadata.name>');
    expect(values.CPU).toBe('<resourceFieldRef: limits.cpu>');
  });

  /**
   * Validates missing references. Expected: a missing ConfigMap, Secret or key is an error (the pod
   * would not start) unless optional, which is an info; the variable is left out either way.
   */
  it('reports missing references, as info when optional', () => {
    const { build, values } = env(pod([
      '    - name: a',
      '      envFrom:',
      '        - configMapRef: {name: nope}',
      '        - secretRef: {name: gone, optional: true}',
      '      env:',
      '        - name: A',
      '          valueFrom: {configMapKeyRef: {name: app-config, key: MISSING}}',
      '        - name: B',
      '          valueFrom: {secretKeyRef: {name: db, key: MISSING, optional: true}}',
      '',
    ].join('\n')));
    expect(values).toEqual({});
    expect(build.diagnostics.map((d) => [d.severity, d.message])).toEqual([
      ['error', 'ConfigMap/nope is not in the manifests of this folder'],
      ['info', 'Secret/gone is not in the manifests of this folder; it is optional'],
      ['error', 'A: ConfigMap/app-config has no key MISSING'],
      ['info', 'B: Secret/db has no key MISSING; it is optional'],
    ]);
  });

  /**
   * Validates names that differ only in case. The kubelet keeps `Foo` and `FOO` as two variables, but
   * the panel merges keys case-insensitively, so it shows one. Expected: one warning naming both
   * spellings, once, and no value quoted.
   */
  it('warns when variable names differ only in case', () => {
    const { build } = env(pod('    - name: a\n      env:\n        - {name: Foo, value: secret-a}\n        - {name: FOO, value: secret-b}\n        - {name: Foo, value: secret-c}\n'));
    expect(build.diagnostics).toEqual([{
      severity: 'warning',
      message: 'Foo and FOO differ only in case: the container gets each, but the panel shows them as one variable',
    }]);
  });

  /**
   * Validates a duplicate env name: the kubelet keeps the last. Expected: the later value wins with the
   * earlier one in its chain.
   */
  it('lets a later duplicate env item win', () => {
    const { merged } = env(pod('    - name: a\n      env:\n        - {name: X, value: "1"}\n        - {name: X, value: "2"}\n'));
    expect(merged.map((e) => [e.key, e.value, e.overridden.map((c) => c.value)])).toEqual([['X', '2', ['1']]]);
  });
});
