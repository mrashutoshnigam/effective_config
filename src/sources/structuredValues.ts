import { formatKeyPath, normalizeKey } from '../engine/keys';
import type { Diagnostic, Layer, LayerEntry, LayerKind } from '../engine/types';
import { parseYamlLayer } from './yamlLayer';

/** What a values layer holds at one key: a mapping, a sequence, a scalar, or an explicit null. */
export type ValueShape = 'map' | 'seq' | 'scalar' | 'null';

/** One structured configuration layer with the shape of each of its keys, which the engine's flat entries do not tell. */
export interface ValuesSource {
  /** The layer as the engine will see it, before the replace rules are applied. */
  layer: Layer;
  /** Shape of every key of the layer below the root, by lower-cased (engine-normalized) key. */
  shapes: Map<string, ValueShape>;
}

/** Identity of a structured file layer. */
export interface ValuesLayerInfo {
  /** Stable layer id. */
  id: string;
  /** Label shown in the panel. */
  label: string;
  /** Layer kind. */
  kind: LayerKind;
  /** Absolute path of the file. */
  filePath: string;
}

/** A values source and the problems met building it. */
export interface ValuesSourceResult {
  /** The source; empty when the file could not be parsed. */
  source: ValuesSource;
  /** Problems met. */
  diagnostics: Diagnostic[];
}

/** How a tool coalesces structured layers; see {@link applyReplaceMerge}. */
export interface ReplaceMergeOptions {
  /** Tool named in the notes, e.g. `Helm` or `Viper`. */
  tool: string;
  /** True when `null` above the lowest layer deletes the key and everything below it (Helm). */
  nullDeletes: boolean;
}

/** The layers after the replace rules and the notes about what they removed. */
export interface ReplaceMergeResult {
  /** Layers, lowest priority first, ready for the merge engine. */
  layers: Layer[];
  /** One info per key whose lower values were replaced or deleted. */
  diagnostics: Diagnostic[];
}

/**
 * Reads a YAML file into a source.
 * @param info Identity of the layer.
 * @param text File contents.
 * @returns The source, whose shapes come from the parser's collections and null scalars, and the
 * parser's diagnostics.
 */
export function yamlValuesSource(info: ValuesLayerInfo, text: string): ValuesSourceResult {
  const parsed = parseYamlLayer(text, info.filePath);
  const shapes = new Map<string, ValueShape>();
  for (const entry of parsed.entries) {
    shapes.set(normalizeKey(entry.key), 'scalar');
  }
  for (const key of parsed.nullKeys) {
    shapes.set(normalizeKey(key), 'null');
  }
  // Empty collections are also entries; their collection kind wins over the scalar set above.
  for (const { key, kind } of parsed.collections) {
    shapes.set(normalizeKey(key), kind);
  }
  return {
    source: { layer: { ...info, sensitive: false, entries: parsed.entries }, shapes },
    diagnostics: parsed.diagnostics,
  };
}

/**
 * Tells whether a normalized key is a key or lies below it.
 * @param key Normalized entry key.
 * @param prefix Normalized key.
 * @returns True for `prefix` itself and every key under it.
 */
function isAtOrBelow(key: string, prefix: string): boolean {
  return key === prefix || key.startsWith(`${prefix}:`);
}

/**
 * Finds the entry a diagnostic about a key should point at, and writes the key as the layer spells it.
 * @param entries Entries of the layer that holds the key.
 * @param key Normalized key.
 * @returns The first entry at or below the key, and the key in that entry's casing as a dotted path.
 */
function describeKey(entries: LayerEntry[], key: string): { entry: LayerEntry | undefined; path: string } {
  const entry = entries.find((e) => isAtOrBelow(normalizeKey(e.key), key));
  const segments = key.split(':').length;
  const spelled = entry ? entry.key.split(':').slice(0, segments).join(':') : key;
  return { entry, path: formatKeyPath(spelled, 'dotted') };
}

/** An entry of a layer being coalesced, and whether it survives. */
interface Kept {
  /** The entry. */
  entry: LayerEntry;
  /** Its normalized key. */
  norm: string;
  /** False once a higher layer replaced or deleted it. */
  live: boolean;
}

/**
 * Indexes a layer's entries under their own key and every ancestor key, so the entries at or below a key
 * are found without scanning the layer. Costs one list slot per key segment of each entry.
 * @param entries The layer's entries.
 * @returns Entries by normalized key prefix, in layer order.
 */
function indexByPrefix(entries: Kept[]): Map<string, Kept[]> {
  const index = new Map<string, Kept[]>();
  for (const k of entries) {
    let at = k.norm.indexOf(':');
    const prefixes = [k.norm];
    while (at >= 0) {
      prefixes.push(k.norm.slice(0, at));
      at = k.norm.indexOf(':', at + 1);
    }
    for (const prefix of prefixes) {
      let list = index.get(prefix);
      if (!list) {
        list = [];
        index.set(prefix, list);
      }
      list.push(k);
    }
  }
  return index;
}

/**
 * Coalesces structured layers the way Helm, Viper and config-rs do, before the merge engine merges them
 * key by key. Two values merge only when both are maps; anything else in the higher layer (a list, a
 * scalar, a map over a non-map) replaces the lower value whole. Sources: Helm's `mergeMaps`
 * (`pkg/cli/values/options.go`) and `coalesceTablesFullKey` (`pkg/chart/v2/util/coalesce.go`), Viper's
 * `mergeMaps` (`util.go`), and config-rs's `Expression::set` (`src/path/mod.rs`). With `nullDeletes`,
 * `null` in a layer above the lowest deletes the key, as Helm documents
 * (https://helm.sh/docs/chart_template_guide/values_files/); otherwise it is an ordinary value. The
 * engine would merge lists by index, as .NET does, so the entries a replacement removes are dropped here.
 * They leave the override chain; one info per replacing key says so instead.
 *
 * Within a replaced subtree, a scalar overriding a scalar at the same key keeps its normal override
 * chain, because both entries exist and the engine already resolves them correctly.
 * @param sources Layers, lowest priority first.
 * @param options The tool's rules.
 * @returns New layers (the inputs are not mutated) and the notes.
 */
export function applyReplaceMerge(sources: readonly ValuesSource[], options: ReplaceMergeOptions): ReplaceMergeResult {
  const note = `${options.tool} replaces lists and non-map values whole instead of merging them by index as .NET does`;
  const kept = sources.map((s) => s.layer.entries.map((entry): Kept => ({ entry, norm: normalizeKey(entry.key), live: true })));
  const indexes = kept.map(indexByPrefix);
  const diagnostics: Diagnostic[] = [];
  for (let hi = sources.length - 1; hi >= 1; hi--) {
    const higher = sources[hi];
    for (const [key, written] of higher.shapes) {
      const deletes = written === 'null' && options.nullDeletes;
      const shape: ValueShape = written === 'null' && !deletes ? 'scalar' : written;
      const hasOwnEntry = (indexes[hi].get(key) ?? []).some((k) => k.live && k.norm === key);
      const losers: string[] = [];
      for (let lo = hi - 1; lo >= 0; lo--) {
        const lowerShape = sources[lo].shapes.get(key);
        if (lowerShape === undefined || (shape === 'map' && lowerShape === 'map')) {
          continue;
        }
        let removed = 0;
        for (const k of indexes[lo].get(key) ?? []) {
          // A non-empty collection above has no entry of its own, so a lower scalar at the key would win.
          const drop = k.norm !== key || deletes || !hasOwnEntry;
          if (k.live && drop) {
            k.live = false;
            removed++;
          }
        }
        if (removed > 0) {
          losers.unshift(sources[lo].layer.label);
        }
      }
      if (losers.length === 0) {
        continue;
      }
      const { entry, path } = describeKey(higher.layer.entries, key);
      let message: string;
      if (deletes) {
        for (const k of indexes[hi].get(key) ?? []) {
          if (k.norm === key) {
            k.live = false;
          }
        }
        message = `${path} is null in ${higher.layer.label}: ${options.tool} removes the key and the values below it`;
      } else {
        message = `${path} in ${higher.layer.label} replaces the value from ${losers.join(', ')}: ${note}`;
      }
      diagnostics.push({ severity: 'info', message, ...(entry?.location ? { location: entry.location } : {}) });
    }
  }
  const layers = sources.map((s, i) => ({ ...s.layer, entries: kept[i].filter((k) => k.live).map((k) => k.entry) }));
  return { layers, diagnostics };
}
