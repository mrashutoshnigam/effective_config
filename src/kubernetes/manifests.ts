import type { Diagnostic, LayerEntry, SourceLocation } from '../engine/types';
import { parseYamlLayer } from '../sources/yamlLayer';

/** Workload kinds whose pod template is read, with the key path of their pod spec. */
export const WORKLOAD_POD_SPECS: Readonly<Record<string, string>> = {
  Pod: 'spec',
  Deployment: 'spec:template:spec',
  StatefulSet: 'spec:template:spec',
  DaemonSet: 'spec:template:spec',
  ReplicaSet: 'spec:template:spec',
  Job: 'spec:template:spec',
  CronJob: 'spec:jobTemplate:spec:template:spec',
};

/** Kind of an object env values can be read from. */
export type DataKind = 'ConfigMap' | 'Secret';

/** A reference to a ConfigMap or Secret. */
export interface ObjectRef {
  /** Kind of the object. */
  kind: DataKind;
  /** Object name. */
  name: string;
  /** True when the pod starts without it (`optional: true`). */
  optional: boolean;
}

/** One `envFrom` item of a container. */
export interface EnvFromSpec {
  /** The object whose keys become variables. */
  ref: ObjectRef;
  /** Text put before every key; empty when none. */
  prefix: string;
  /** Where the item is written. */
  location?: SourceLocation;
}

/** Where an `env` item takes its value from. */
export type EnvVarSource =
  | { kind: 'value'; value: string }
  | { kind: 'configMapKeyRef' | 'secretKeyRef'; name: string; key: string; optional: boolean }
  | { kind: 'fieldRef' | 'resourceFieldRef'; path: string };

/** One `env` item of a container. */
export interface EnvVarSpec {
  /** Variable name. */
  name: string;
  /** Its value or where the value comes from. */
  source: EnvVarSource;
  /** Where the value (or `valueFrom`) is written. */
  location?: SourceLocation;
}

/** One container of a workload's pod template. */
export interface ContainerSpec {
  /** The workload, as `Kind/name`. */
  workload: string;
  /** Container name. */
  name: string;
  /** True for an init container. */
  init: boolean;
  /** The workload's `metadata.namespace`, when written. */
  namespace: string | undefined;
  /** File the workload is written in. */
  filePath: string;
  /** `envFrom` items in order. */
  envFrom: EnvFromSpec[];
  /** `env` items in order. */
  env: EnvVarSpec[];
}

/** A value of a ConfigMap or (decoded) Secret. */
export interface DataValue {
  /** The value. */
  value: string;
  /** Where it is written. */
  location?: SourceLocation;
}

/** A ConfigMap or Secret. */
export interface DataObject {
  /** Kind of the object. */
  kind: DataKind;
  /** Object name. */
  name: string;
  /** `metadata.namespace`, when written. */
  namespace: string | undefined;
  /** File the object is written in. */
  filePath: string;
  /** Keys and values; Secret values are decoded, `stringData` winning over `data`. */
  data: Map<string, DataValue>;
}

/** The containers and data objects of one or more manifest files. */
export interface ManifestSet {
  /** Containers of every workload, in file order, init containers first per workload. */
  containers: ContainerSpec[];
  /** ConfigMaps and Secrets, in file order. */
  resources: DataObject[];
  /** Problems met reading the files. */
  diagnostics: Diagnostic[];
}

/** Key-path access to one flattened YAML document. */
class FlatDoc {
  /** Entries by flattened key. */
  private readonly byKey = new Map<string, LayerEntry>();
  /** Every key and every ancestor of a key. */
  private readonly paths = new Set<string>();

  /**
   * Indexes a document.
   * @param entries The document's entries from {@link parseYamlLayer}.
   */
  constructor(private readonly entries: LayerEntry[]) {
    for (const entry of entries) {
      this.byKey.set(entry.key, entry);
      let at = entry.key.length;
      while (at > 0) {
        this.paths.add(entry.key.slice(0, at));
        at = entry.key.lastIndexOf(':', at - 1);
      }
    }
  }

  /**
   * Reads a scalar.
   * @param key Flattened key.
   * @returns Its text, or undefined when the key holds no scalar.
   */
  text(key: string): string | undefined {
    return this.byKey.get(key)?.value ?? undefined;
  }

  /**
   * Reads a boolean flag the way YAML writes `true`.
   * @param key Flattened key.
   * @returns True for `true` in any case.
   */
  flag(key: string): boolean {
    return /^true$/i.test(this.text(key) ?? '');
  }

  /**
   * Tells whether anything is written at or below a key.
   * @param key Flattened key.
   * @returns True when the key exists.
   */
  has(key: string): boolean {
    return this.paths.has(key);
  }

  /**
   * Counts the items of a sequence.
   * @param key Flattened key of the sequence.
   * @returns Number of consecutive indexes from 0 written below it.
   */
  count(key: string): number {
    let n = 0;
    while (this.has(`${key}:${n}`)) {
      n++;
    }
    return n;
  }

  /**
   * Lists the scalar children of a mapping.
   * @param key Flattened key of the mapping.
   * @returns Child names and their entries, in document order.
   */
  children(key: string): [string, LayerEntry][] {
    const prefix = `${key}:`;
    return this.entries
      .filter((e) => e.key.startsWith(prefix) && !e.key.includes(':', prefix.length) && e.value !== null)
      .map((e) => [e.key.slice(prefix.length), e]);
  }

  /**
   * Locates the first value at or below a key.
   * @param key Flattened key.
   * @returns The location of the first such entry, if any.
   */
  locate(key: string): SourceLocation | undefined {
    return this.entries.find((e) => e.key === key || e.key.startsWith(`${key}:`))?.location;
  }
}

/**
 * Decodes Secret `data`, which the API server stores as standard base64.
 * @param text The encoded value; whitespace is ignored, as in a folded YAML string.
 * @returns The decoded UTF-8 text, or undefined when it is not valid base64.
 */
function decodeBase64(text: string): string | undefined {
  const compact = text.replace(/\s+/g, '');
  if (compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) {
    return undefined;
  }
  return Buffer.from(compact, 'base64').toString('utf8');
}

/**
 * Reads the `env` and `envFrom` of one container.
 * @param doc The workload document.
 * @param base Flattened key of the container.
 * @param label `Kind/name › container`, for diagnostics.
 * @param diagnostics Receives malformed items.
 * @returns The container's env sources.
 */
function readEnv(doc: FlatDoc, base: string, label: string, diagnostics: Diagnostic[]): Pick<ContainerSpec, 'env' | 'envFrom'> {
  const env: EnvVarSpec[] = [];
  for (let i = 0, n = doc.count(`${base}:env`); i < n; i++) {
    const item = `${base}:env:${i}`;
    const name = doc.text(`${item}:name`);
    if (!name) {
      diagnostics.push({ severity: 'warning', message: `${label}: an env item has no name and is skipped`, location: doc.locate(item) });
      continue;
    }
    const from = `${item}:valueFrom`;
    let source: EnvVarSource;
    if (doc.has(`${from}:configMapKeyRef`) || doc.has(`${from}:secretKeyRef`)) {
      const kind = doc.has(`${from}:configMapKeyRef`) ? 'configMapKeyRef' : 'secretKeyRef';
      const ref = `${from}:${kind}`;
      source = { kind, name: doc.text(`${ref}:name`) ?? '', key: doc.text(`${ref}:key`) ?? '', optional: doc.flag(`${ref}:optional`) };
    } else if (doc.has(`${from}:fieldRef`)) {
      source = { kind: 'fieldRef', path: doc.text(`${from}:fieldRef:fieldPath`) ?? '' };
    } else if (doc.has(`${from}:resourceFieldRef`)) {
      source = { kind: 'resourceFieldRef', path: doc.text(`${from}:resourceFieldRef:resource`) ?? '' };
    } else {
      source = { kind: 'value', value: doc.text(`${item}:value`) ?? '' };
    }
    const location = doc.locate(`${item}:value`) ?? doc.locate(from) ?? doc.locate(`${item}:name`);
    env.push({ name, source, ...(location ? { location } : {}) });
  }

  const envFrom: EnvFromSpec[] = [];
  for (let i = 0, n = doc.count(`${base}:envFrom`); i < n; i++) {
    const item = `${base}:envFrom:${i}`;
    const kind: DataKind | undefined = doc.has(`${item}:configMapRef`) ? 'ConfigMap' : doc.has(`${item}:secretRef`) ? 'Secret' : undefined;
    const location = doc.locate(item);
    if (kind === undefined) {
      diagnostics.push({ severity: 'warning', message: `${label}: an envFrom item names no configMapRef or secretRef and is skipped`, location });
      continue;
    }
    const ref = `${item}:${kind === 'ConfigMap' ? 'configMapRef' : 'secretRef'}`;
    envFrom.push({
      ref: { kind, name: doc.text(`${ref}:name`) ?? '', optional: doc.flag(`${ref}:optional`) },
      prefix: doc.text(`${item}:prefix`) ?? '',
      ...(location ? { location } : {}),
    });
  }
  return { env, envFrom };
}

/**
 * Reads the data of a ConfigMap or Secret document.
 * @param doc The document.
 * @param kind Its kind.
 * @param label `Kind/name`, for diagnostics.
 * @param diagnostics Receives undecodable Secret values; their text is never quoted.
 * @returns The keys and values.
 */
function readData(doc: FlatDoc, kind: DataKind, label: string, diagnostics: Diagnostic[]): Map<string, DataValue> {
  const data = new Map<string, DataValue>();
  for (const [key, entry] of doc.children('data')) {
    const value = kind === 'Secret' ? decodeBase64(entry.value ?? '') : entry.value ?? '';
    if (value === undefined) {
      diagnostics.push({ severity: 'error', message: `${label}: data.${key} is not valid base64`, location: entry.location });
      continue;
    }
    data.set(key, { value, location: entry.location });
  }
  if (kind === 'Secret') {
    // The API server merges stringData into data, stringData winning.
    for (const [key, entry] of doc.children('stringData')) {
      data.set(key, { value: entry.value ?? '', location: entry.location });
    }
  }
  return data;
}

/**
 * Reads the workloads, ConfigMaps and Secrets of one manifest file. Documents of other kinds, and YAML
 * that is not a Kubernetes object at all, are ignored. Parsing goes through {@link parseYamlLayer}, so
 * aliases are expanded within its limits and every value keeps its line and column.
 * @param text File contents.
 * @param filePath Path recorded in locations.
 * @returns Containers, data objects and problems; a file the parser rejects yields only its error.
 */
export function readManifests(text: string, filePath: string): ManifestSet {
  const parsed = parseYamlLayer(text, filePath);
  const diagnostics = parsed.diagnostics.filter((d) => !(d.severity === 'info' && d.message === 'empty file'));
  const set: ManifestSet = { containers: [], resources: [], diagnostics };
  for (const entries of parsed.documents) {
    const doc = new FlatDoc(entries);
    const kind = doc.text('kind') ?? '';
    const name = doc.text('metadata:name') ?? '';
    const namespace = doc.text('metadata:namespace') || undefined;
    if (kind === 'ConfigMap' || kind === 'Secret') {
      set.resources.push({ kind, name, namespace, filePath, data: readData(doc, kind, `${kind}/${name}`, diagnostics) });
      continue;
    }
    const podSpec = Object.hasOwn(WORKLOAD_POD_SPECS, kind) ? WORKLOAD_POD_SPECS[kind] : undefined;
    if (podSpec === undefined) {
      continue;
    }
    const workload = `${kind}/${name}`;
    for (const [list, init] of [['initContainers', true], ['containers', false]] as const) {
      for (let i = 0, n = doc.count(`${podSpec}:${list}`); i < n; i++) {
        const base = `${podSpec}:${list}:${i}`;
        const container = doc.text(`${base}:name`) ?? `#${i}`;
        set.containers.push({ workload, name: container, init, namespace, filePath, ...readEnv(doc, base, `${workload} › ${container}`, diagnostics) });
      }
    }
  }
  return set;
}
