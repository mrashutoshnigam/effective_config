import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { readFileSync } from 'node:fs';
import { mergeLayers } from '../../src/engine/merge';
import { HelmProvider, type HelmProviderOptions } from '../../src/helm/helmProvider';
import { findHelmProjects, HELM_EXCLUDE_GLOB, HELM_KIND, HELM_MARKER_GLOB, listValuesFiles, ownsHelmFileName } from '../../src/helm/projectDiscovery';
import { readHelmSettings } from '../../src/helm/settings';
import type { ProjectInfo, Selection } from '../../src/provider';
import type { SettingsSource } from '../../src/settings';
import { memoryFs } from './support/memoryFs';

/** Chart directory of the in-memory fixture. */
const DIR = path.join('/c');

/** The in-memory copy of `test/fixtures/HelmChart`. */
const FIXTURE: Record<string, string> = {
  '/c/Chart.yaml': 'apiVersion: v2\nname: web\nversion: 0.1.0\n',
  '/c/values.yaml': [
    'replicaCount: 1',
    'image:',
    '  repository: nginx',
    '  tag: "1.25"',
    'tolerations:',
    '  - key: a',
    '  - key: b',
    'ingress:',
    '  enabled: false',
    '',
  ].join('\n'),
  '/c/values-prod.yaml': 'replicaCount: 3\ntolerations:\n  - key: prod\n',
  '/c/values.staging.yml': 'image:\n  tag: "1.26-rc"\n',
  '/c/values-secrets.yaml': 'db:\n  password: hunter2\n',
  '/c/extra.yaml': 'ingress: null\n',
};

/** The Helm project of the fixture. */
const PROJECT: ProjectInfo = { id: path.join(DIR, 'Chart.yaml'), name: 'c', dir: DIR, projectFile: path.join(DIR, 'Chart.yaml'), kind: 'helm' };

/**
 * Builds a provider over the fixture.
 * @param options Options replacing the defaults.
 * @param files Files replacing or adding to the fixture.
 * @returns The provider.
 */
const make = (options: Partial<HelmProviderOptions> = {}, files: Record<string, string> = {}): HelmProvider =>
  new HelmProvider({ fs: memoryFs({ ...FIXTURE, ...files }), valueFiles: [], set: [], ...options });

/**
 * Builds and merges the layers of a selection.
 * @param provider The provider.
 * @param selection The values file to apply.
 * @returns The build and the merged entries by key.
 */
const build = async (provider: HelmProvider, selection: Selection = { environment: 'values.yaml' }) => {
  const result = await provider.buildLayers(PROJECT, selection);
  return { build: result, byKey: new Map(mergeLayers(result.layers, ['*password*']).map((e) => [e.key, e])) };
};

describe('Helm project discovery', () => {
  /**
   * Validates one project per chart folder. Expected: a project identified by its `Chart.yaml`, named
   * after the folder, of kind `helm`, sorted by name; charts under `node_modules` or `.git` are skipped.
   */
  it('finds one project per Chart.yaml outside ignored folders', () => {
    const projects = findHelmProjects([
      path.join('/ws', 'web', 'Chart.yaml'),
      path.join('/ws', 'api', 'Chart.yaml'),
      path.join('/ws', 'node_modules', 'x', 'Chart.yaml'),
    ]);
    expect(projects.map((p) => [p.name, p.kind, p.projectFile])).toEqual([
      ['api', HELM_KIND, path.join('/ws', 'api', 'Chart.yaml')],
      ['web', HELM_KIND, path.join('/ws', 'web', 'Chart.yaml')],
    ]);
    expect(HELM_MARKER_GLOB).toBe('**/Chart.yaml');
    expect(HELM_EXCLUDE_GLOB).toBe('**/{node_modules,.git}/**');
  });

  /**
   * Validates the values files the environment dropdown offers. Expected: `values-*.yaml` and
   * `values.*.yml` overlays sorted by name, without `values.yaml` itself or other files.
   */
  it('lists values overlays for the dropdown', () => {
    expect(listValuesFiles(['values.yaml', 'values-prod.yaml', 'Chart.yaml', 'values.staging.yml', 'values.schema.json', 'myvalues.yaml']))
      .toEqual(['values-prod.yaml', 'values.staging.yml']);
  });

  /**
   * Validates file ownership for the command's entry point. Expected: `Chart.yaml` and values files
   * belong to Helm; a compose file does not.
   */
  it('claims Chart.yaml and values files', () => {
    expect(ownsHelmFileName('Chart.yaml')).toBe(true);
    expect(ownsHelmFileName('values-prod.yaml')).toBe(true);
    expect(ownsHelmFileName('compose.yaml')).toBe(false);
  });
});

describe('readHelmSettings', () => {
  /**
   * Builds a settings source over a plain map.
   * @param values Values by key relative to the `effectiveConfig` section.
   * @returns The source.
   */
  const source = (values: Record<string, unknown>): SettingsSource => ({ get: <T>(key: string) => values[key] as T | undefined });

  /**
   * Validates defaults and bad input. Expected: `[]` for unset or non-array values; non-strings dropped.
   */
  it('reads helm.valueFiles and helm.set, dropping invalid values', () => {
    expect(readHelmSettings(source({}))).toEqual({ valueFiles: [], set: [] });
    expect(readHelmSettings(source({ 'helm.valueFiles': ['a.yaml', 1], 'helm.set': 'x=1' }))).toEqual({ valueFiles: ['a.yaml'], set: [] });
  });

  /**
   * Validates the manifest declarations. Expected: both settings are string arrays defaulting to `[]`
   * with `resource` scope, so each chart folder may set its own.
   */
  it('matches the declarations in package.json', () => {
    const manifest = JSON.parse(readFileSync(path.join(__dirname, '../../package.json'), 'utf8')) as {
      contributes: { configuration: { properties: Record<string, unknown> } };
    };
    for (const key of ['effectiveConfig.helm.valueFiles', 'effectiveConfig.helm.set']) {
      expect(manifest.contributes.configuration.properties[key]).toMatchObject({ type: 'array', default: [], scope: 'resource' });
    }
  });
});

describe('HelmProvider.describe', () => {
  /**
   * Validates the pickers. Expected: no profiles; the dropdown offers `values.yaml` (chart defaults
   * only) then the overlays; `values.yaml` is preselected; the dotted key style and the watch globs.
   */
  it('offers values.yaml and the overlays', async () => {
    const d = await make().describe(PROJECT);
    expect(d.profiles).toEqual([]);
    expect(d.environments).toEqual(['values.yaml', 'values-prod.yaml', 'values-secrets.yaml', 'values.staging.yml']);
    expect(d.defaultSelection).toEqual({ environment: 'values.yaml' });
    expect(d.keyStyle).toBe('dotted');
    expect(d.mergeLabel).toBe('Simulated — helm install (values.yaml, -f files, --set; lists replace, maps merge)');
    expect(d.watchGlobs).toEqual(['Chart.yaml', 'values.yaml', 'values-*.yaml', 'values-*.yml', 'values.*.yaml', 'values.*.yml']);
  });
});

describe('HelmProvider.buildLayers', () => {
  /**
   * Validates the chart defaults alone. Expected: one `values.yaml` layer with located values.
   */
  it('shows the chart defaults for values.yaml', async () => {
    const { build: b, byKey } = await build(make());
    expect(b.layers.map((l) => l.label)).toEqual(['values.yaml']);
    expect(byKey.get('image:tag')?.value).toBe('1.25');
    expect(byKey.get('image:tag')?.winner.location).toEqual({ filePath: path.join(DIR, 'values.yaml'), line: 3, column: 7 });
    expect(b.diagnostics).toEqual([]);
  });

  /**
   * Validates the acceptance case: a values overlay replaces the chart's list and overrides a scalar.
   * Expected: `replicaCount` 3 from the overlay with the default in its chain; one toleration left;
   * the replace info.
   */
  it('applies the selected overlay with list replace and provenance', async () => {
    const { build: b, byKey } = await build(make(), { environment: 'values-prod.yaml' });
    expect(b.layers.map((l) => [l.label, l.kind])).toEqual([['values.yaml', 'helmValues'], ['values-prod.yaml', 'helmValuesFile']]);
    expect(byKey.get('replicaCount')?.value).toBe('3');
    expect(byKey.get('replicaCount')?.overridden.map((c) => c.layerLabel)).toEqual(['values.yaml']);
    expect([...byKey.keys()].filter((k) => k.startsWith('tolerations'))).toEqual(['tolerations:0:key']);
    expect(b.diagnostics.map((d) => d.message)).toEqual([
      'tolerations in values-prod.yaml replaces the value from values.yaml: Helm replaces lists and non-map values whole instead of merging them by index as .NET does',
    ]);
  });

  /**
   * Validates the full order: overlay, then `helm.valueFiles`, then `helm.set`. Expected: `--set` wins
   * over both files, `extra.yaml`'s null deletes `ingress`, and the layers are in Helm's order.
   */
  it('applies valueFiles and --set after the overlay', async () => {
    const { build: b, byKey } = await build(make({ valueFiles: ['extra.yaml'], set: ['image.tag=2.0'] }), { environment: 'values.staging.yml' });
    expect(b.layers.map((l) => l.label)).toEqual(['values.yaml', 'values.staging.yml', 'extra.yaml', '--set']);
    expect(byKey.get('image:tag')?.value).toBe('2.0');
    expect(byKey.get('image:tag')?.overridden.map((c) => c.layerLabel)).toEqual(['values.yaml', 'values.staging.yml']);
    expect(byKey.has('ingress:enabled')).toBe(false);
  });

  /**
   * Validates that a values file named for secrets is masked as a whole. Expected: the layer is
   * sensitive.
   */
  it('marks values files named for secrets as sensitive', async () => {
    const { build: b } = await build(make(), { environment: 'values-secrets.yaml' });
    expect(b.layers[1].sensitive).toBe(true);
  });

  /**
   * Validates missing files. Expected: a missing `-f` file or overlay is an error (Helm fails), a chart
   * without `values.yaml` is an info and still applies the overlays.
   */
  it('reports missing values files', async () => {
    const missing = await build(make({ valueFiles: ['nope.yaml'] }), { environment: 'values-gone.yaml' });
    expect(missing.build.diagnostics.map((d) => [d.severity, d.message])).toEqual([
      ['error', 'values file not found: values-gone.yaml'],
      ['error', 'values file not found: nope.yaml'],
    ]);
    const noDefaults = new HelmProvider({ fs: memoryFs({ '/c/Chart.yaml': 'name: c\n', '/c/values-prod.yaml': 'a: 1\n' }), valueFiles: [], set: [] });
    const r = await noDefaults.buildLayers(PROJECT, { environment: 'values-prod.yaml' });
    expect(r.diagnostics).toEqual([{ severity: 'info', message: 'the chart has no values.yaml' }]);
    expect(mergeLayers(r.layers, []).map((e) => e.key)).toEqual(['a']);
  });

  /**
   * Validates --set errors and parse errors surface without stopping the build. Expected: the --set
   * error and the YAML error, and the valid values still shown.
   */
  it('reports --set and YAML problems and keeps the rest', async () => {
    const { build: b, byKey } = await build(make({ set: ['oops'] }, { '/c/values-prod.yaml': 'a: "x\n' }), { environment: 'values-prod.yaml' });
    expect(b.diagnostics.map((d) => d.severity)).toEqual(['error', 'error']);
    expect(b.diagnostics[1].message).toBe('effectiveConfig.helm.set entry 1: key has no value');
    expect(byKey.get('replicaCount')?.value).toBe('1');
  });

  /**
   * Validates the watch paths. Expected: Chart.yaml, values.yaml, every overlay and every listed file,
   * whether it exists or not.
   */
  it('watches the chart files, overlays and listed files', async () => {
    const { build: b } = await build(make({ valueFiles: ['nope.yaml'] }));
    expect(b.watchPaths.sort()).toEqual([
      'Chart.yaml', 'nope.yaml', 'values-prod.yaml', 'values-secrets.yaml', 'values.staging.yml', 'values.yaml',
    ].map((f) => path.join(DIR, f)).sort());
  });
});
