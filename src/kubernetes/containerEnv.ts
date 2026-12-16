import type { Diagnostic, Layer, LayerEntry } from '../engine/types';
import { isSecretNamed } from '../sources/secretFiles';
import type { ContainerSpec, DataKind, DataObject, DataValue, EnvVarSpec } from './manifests';

/** Namespace an object without `metadata.namespace` is applied to by default. */
const DEFAULT_NAMESPACE = 'default';

/** A value with `$(VAR)` references expanded. */
export interface ExpandedValue {
  /** The expanded value. */
  value: string;
  /** Names of the variables that were substituted, in order of first use. */
  references: string[];
}

/** The layers of one container's environment. */
export interface ContainerLayers {
  /** Layers, lowest priority first: each `envFrom` source, then `env` in runs. */
  layers: Layer[];
  /** Missing objects and keys. */
  diagnostics: Diagnostic[];
}

/**
 * Expands `$(VAR)` references the way the kubelet expands `env` values (`third_party/forked/golang/expansion`
 * in Kubernetes): a known variable is substituted, an unknown one stays as written, `$$` is a literal `$`,
 * and any other `$` (including an unclosed `$(`) stays literal. One pass; substituted text is not expanded again.
 * @param input The value as written.
 * @param lookup Returns a variable defined earlier in the container, or undefined.
 * @returns The expanded value and the names it used.
 */
export function expandDependentVars(input: string, lookup: (name: string) => string | undefined): ExpandedValue {
  let value = '';
  const references: string[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch !== '$' || i + 1 >= input.length) {
      value += ch;
      i++;
      continue;
    }
    const next = input[i + 1];
    if (next === '$') {
      value += '$';
      i += 2;
      continue;
    }
    if (next === '(') {
      const close = input.indexOf(')', i + 2);
      if (close < 0) {
        value += input.slice(i);
        break;
      }
      const name = input.slice(i + 2, close);
      const found = lookup(name);
      if (found === undefined) {
        value += input.slice(i, close + 1);
      } else {
        value += found;
        if (!references.includes(name)) {
          references.push(name);
        }
      }
      i = close + 1;
      continue;
    }
    value += `$${next}`;
    i += 2;
  }
  return { value, references };
}

/**
 * Finds a ConfigMap or Secret in a namespace.
 * @param resources All data objects of the folder.
 * @param kind Kind wanted.
 * @param name Name wanted.
 * @param namespace Namespace of the pod.
 * @returns The object, or undefined.
 */
function findObject(resources: readonly DataObject[], kind: DataKind, name: string, namespace: string): DataObject | undefined {
  return resources.find((r) => r.kind === kind && r.name === name && (r.namespace ?? DEFAULT_NAMESPACE) === namespace);
}

/**
 * Builds the layers of a container's environment as the kubelet does (`makeEnvironmentVariables` in
 * `pkg/kubelet/kubelet_pods.go`): every `envFrom` source in order, a later source winning for a repeated
 * key, then every `env` item in order, `env` winning over `envFrom` and a later item over an earlier one.
 * `$(VAR)` in an `env` value sees every variable defined before it. `env` items are split into runs
 * of plain and `secretKeyRef` values, each run one layer, so Secret values are masked while their order
 * is kept. References resolve in the pod's namespace, as the kubelet does.
 * @param container The container.
 * @param resources ConfigMaps and Secrets of the folder.
 * @param projectDir Manifest folder, which decides whether a ConfigMap's file is secret-named.
 * @returns The layers and the diagnostics for missing objects or keys.
 */
export function buildContainerLayers(container: ContainerSpec, resources: readonly DataObject[], projectDir: string): ContainerLayers {
  const namespace = container.namespace ?? DEFAULT_NAMESPACE;
  const diagnostics: Diagnostic[] = [];
  const defined = new Map<string, string>();
  const layers: Layer[] = [];

  /**
   * Reports a missing object or key.
   * @param message What is missing.
   * @param optional True when the pod starts without it.
   * @param location Where the reference is written.
   */
  const missing = (message: string, optional: boolean, location: EnvVarSpec['location']): void => {
    diagnostics.push({ severity: optional ? 'info' : 'error', message: optional ? `${message}; it is optional` : message, ...(location ? { location } : {}) });
  };

  container.envFrom.forEach(({ ref, prefix, location }, index) => {
    const object = findObject(resources, ref.kind, ref.name, namespace);
    if (!object) {
      missing(`${ref.kind}/${ref.name} is not in the manifests of this folder`, ref.optional, location);
      return;
    }
    const entries: LayerEntry[] = [...object.data].map(([key, data]) => {
      defined.set(prefix + key, data.value);
      return { key: prefix + key, value: data.value, ...(data.location ? { location: data.location } : {}) };
    });
    layers.push({
      id: `envFrom:${index}`,
      label: `envFrom ${ref.kind}/${ref.name}${prefix ? ` (prefix ${prefix})` : ''}`,
      kind: ref.kind === 'Secret' ? 'k8sSecret' : 'k8sConfigMap',
      sensitive: ref.kind === 'Secret',
      filePath: object.filePath,
      entries,
    });
  });

  let run: Layer | undefined;
  for (const item of container.env) {
    let entry: LayerEntry;
    const at = item.location ? { location: item.location } : {};
    const { source } = item;
    if (source.kind === 'value') {
      const expanded = expandDependentVars(source.value, (n) => defined.get(n));
      entry = { key: item.name, value: expanded.value, ...at, ...(expanded.references.length > 0 ? { references: expanded.references } : {}) };
    } else if ('path' in source) {
      entry = { key: item.name, value: `<${source.kind}: ${source.path}>`, ...at };
    } else {
      const kind: DataKind = source.kind === 'configMapKeyRef' ? 'ConfigMap' : 'Secret';
      const object = findObject(resources, kind, source.name, namespace);
      const data: DataValue | undefined = object?.data.get(source.key);
      if (!object) {
        missing(`${item.name}: ${kind}/${source.name} is not in the manifests of this folder`, source.optional, item.location);
        continue;
      }
      if (!data) {
        missing(`${item.name}: ${kind}/${source.name} has no key ${source.key}`, source.optional, item.location);
        continue;
      }
      // The entry sits in the container's layer, so the file name of the object has to be checked here.
      entry = { key: item.name, value: data.value, ...at, ...(isSecretNamed(projectDir, object.filePath) ? { sensitive: true as const } : {}) };
    }
    defined.set(item.name, entry.value ?? '');
    const sensitive = source.kind === 'secretKeyRef';
    if (run === undefined || run.sensitive !== sensitive) {
      run = { id: `env:${layers.length}`, label: sensitive ? 'env (secretKeyRef)' : 'env', kind: 'k8sEnv', sensitive, filePath: container.filePath, entries: [] };
      layers.push(run);
    }
    run.entries.push(entry);
  }
  diagnostics.push(...caseCollisions(layers));
  return { layers, diagnostics };
}

/**
 * Finds variable names that differ only in case. The kubelet keeps them as distinct variables (its
 * environment map is keyed by the exact name), but the merge engine matches keys case-insensitively, so
 * the panel would show one of them silently.
 * @param layers The container's layers.
 * @returns One warning per group of names, naming each spelling once in order of first use; no values.
 */
function caseCollisions(layers: readonly Layer[]): Diagnostic[] {
  const spellings = new Map<string, string[]>();
  for (const { key } of layers.flatMap((l) => l.entries)) {
    const group = spellings.get(key.toLowerCase()) ?? [];
    if (!group.includes(key)) {
      group.push(key);
    }
    spellings.set(key.toLowerCase(), group);
  }
  return [...spellings.values()]
    .filter((group) => group.length > 1)
    .map((group) => ({
      severity: 'warning' as const,
      message: `${group.slice(0, -1).join(', ')} and ${group[group.length - 1]} differ only in case: the container gets each, but the panel shows them as one variable`,
    }));
}
