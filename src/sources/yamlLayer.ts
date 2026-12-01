import { LineCounter, isAlias, isMap, isScalar, isSeq, parseAllDocuments, visit } from 'yaml';
import type { Alias, CollectionTag, Document, Node, Pair, Scalar, ScalarTag, YAMLError, YAMLMap, YAMLSeq } from 'yaml';
import type { Diagnostic, LayerEntry, SourceLocation } from '../engine/types';
import { stripBom } from './jsonLayer';

/**
 * Most nodes one file may expand to. Bounds the work an untrusted file can cause through aliases, which
 * would otherwise freeze the extension host; far above what the panel can usefully show.
 */
const MAX_EXPANDED_NODES = 1_000_000;

/**
 * Most characters the flattened keys of one file and their references may total. Bounds memory, since each
 * repeats its parents, so a short file with a long key can expand to gigabytes when the merge engine reads
 * them.
 */
const MAX_KEY_CHARS = 32_000_000;

/** Deepest nesting one file may expand to, so that chains of aliases cannot overflow the stack. */
const MAX_NESTING = 512;

/** Result of parsing one YAML configuration file. */
export interface YamlLayerParseResult {
  /**
   * Flattened entries of all documents in file order (empty on error). When the layer is merged, a key
   * repeated in a later document overrides the earlier one. This works key by key, as between layers, so
   * a shorter array in a later document keeps the earlier document's remaining items.
   */
  entries: LayerEntry[];
  /** The same entries per document, by position in the file; an empty document is an empty list. */
  documents: LayerEntry[][];
  /** Problems found while parsing. */
  diagnostics: Diagnostic[];
  /** Nodes carrying one of {@link YamlLayerOptions.knownTags}, in the order they were flattened; empty by default. */
  tags: YamlTagRecord[];
  /** Flattened keys whose scalar was null (`FOO:`, `~`, `null`), unlike `""`; empty by default. */
  nullKeys: string[];
  /**
   * Every mapping and sequence below the root, in flattening order. Tells `{}` from `[]`, which both
   * flatten to one null-valued entry, and a sequence from a mapping with numeric keys.
   */
  collections: YamlCollectionRecord[];
}

/** Kind of a YAML collection. */
export type YamlCollectionKind = 'map' | 'seq';

/** A mapping or sequence and the flattened key it was flattened to. */
export interface YamlCollectionRecord {
  /** Flattened key of the collection. */
  key: string;
  /** Whether it is a mapping or a sequence. */
  kind: YamlCollectionKind;
}

/** Options of {@link parseYamlLayer}. */
export interface YamlLayerOptions {
  /** Tags (e.g. `!reset`) accepted on any node and reported in `tags`. Other tags still warn. */
  knownTags?: readonly string[];
}

/** A node carrying a known tag. */
export interface YamlTagRecord {
  /** Flattened key the tagged node was flattened to. */
  key: string;
  /** The tag as written, e.g. `!reset`. */
  tag: string;
  /** Where the tag token is written; for a node reached through an alias, at the anchored node. */
  location: SourceLocation;
}

/** A problem that makes the whole file unusable, raised while flattening. */
class YamlLayerError extends Error {
  /**
   * Creates the error.
   * @param message Message shown to the user; must not quote values from the file.
   * @param offset Character offset the problem refers to.
   */
  constructor(message: string, readonly offset: number) {
    super(message);
  }
}

/** One key of a mapping after merge keys are applied. */
interface FlatPair {
  /** Key segment contributed to the flattened key. */
  segment: string;
  /** Key node, which locates a key without a value. */
  key: Node;
  /** Value node; null for a key without a value, such as `x` in `{x, y: 1}`. */
  value: Node | null;
  /** Key this pair was merged from, when it came through a merge key. */
  origin?: string;
}

/** What one file may still expand to, shared by all its documents. */
interface ExpansionBudget {
  /** Nodes left; see {@link MAX_EXPANDED_NODES}. */
  nodes: number;
  /** Flattened key and reference characters left; see {@link MAX_KEY_CHARS}. */
  keyChars: number;
}

/** A `<<` key of a mapping, waiting to be expanded. */
interface MergeSlot {
  /** The merge key node. */
  key: Node;
  /** The merge value node; null when the key has no value. */
  merge: Node | null;
}

/** A mapping named by a merge value. */
interface MergeSource {
  /** The mapping whose keys are merged. */
  map: YAMLMap;
  /** Flattened key the mapping was defined at; undefined for an inline mapping with no anchor. */
  path: string | undefined;
}

/**
 * Builds parser tag definitions that accept a tag on a mapping, a sequence or a scalar and leave the
 * node as it is, so the tag is kept on the node instead of raising `TAG_RESOLVE_FAILED`.
 * @param tag Tag as written, e.g. `!reset`.
 * @returns One definition per node kind.
 */
function identityTags(tag: string): (CollectionTag | ScalarTag)[] {
  /**
   * Returns a collection unchanged.
   * @param node The parsed collection.
   * @returns The same collection.
   */
  const keep = (node: YAMLMap.Parsed | YAMLSeq.Parsed): YAMLMap.Parsed | YAMLSeq.Parsed => node;
  const map: CollectionTag = { tag, collection: 'map', default: false, resolve: keep };
  const seq: CollectionTag = { tag, collection: 'seq', default: false, resolve: keep };
  const scalar: ScalarTag = { tag, default: false, resolve: (source: string) => source };
  return [map, seq, scalar];
}

/**
 * Converts a scalar to its configuration value: strings decoded, null as `""`, anything else as raw
 * source text, because each consumer parses configuration strings its own way.
 * @param node Scalar node.
 * @returns The value.
 */
function scalarValue(node: Scalar): string {
  if (node.value === null) {
    return '';
  }
  return typeof node.value === 'string' ? node.value : String(node.source ?? node.value);
}

/**
 * Gets the offset where a node starts.
 * @param node Parsed node.
 * @returns The 0-based character offset of its first token.
 */
function startOf(node: Node): number {
  return node.range?.[0] ?? 0;
}

/**
 * Joins a key prefix and a segment.
 * @param prefix Key so far; empty at the root.
 * @param segment Segment to add.
 * @returns The `:`-joined key.
 */
function joinKey(prefix: string, segment: string): string {
  return prefix ? `${prefix}:${segment}` : segment;
}

/**
 * Extends a source key by one segment.
 * @param origin Key a collection was reached from, when it was reached through an alias or merge key.
 * @param segment Segment of a child.
 * @returns The child's source key, or undefined when there is no source key.
 */
function originBelow(origin: string | undefined, segment: string): string | undefined {
  return origin === undefined ? undefined : joinKey(origin, segment);
}

/**
 * Tells whether a document holds nothing: comments only, a bare marker or an explicit null.
 * @param doc Parsed document.
 * @returns True when the document is empty.
 */
function isEmptyDocument(doc: Document): boolean {
  return doc.contents === null || (isScalar(doc.contents) && doc.contents.value === null);
}

/**
 * Tells whether a mapping key is the merge key: a plain `<<`, which the parser resolves to a symbol.
 * A quoted `"<<"` stays an ordinary string.
 * @param key Mapping key node.
 * @returns True for the merge key.
 */
function isMergeKey(key: Node): boolean {
  return isScalar(key) && typeof key.value === 'symbol';
}

/**
 * Maps each alias of a document to the node it refers to, the most recent anchor of that name before it.
 * One pass in document order, because the parser's `Alias.resolve` rescans the document on every call,
 * which is quadratic on files with many aliases.
 * @param doc Parsed document.
 * @returns The targets; an alias with no anchor before it has none.
 */
function resolveAliases(doc: Document): Map<Alias, Node> {
  const targets = new Map<Alias, Node>();
  const anchors = new Map<string, Node>();
  visit(doc, {
    /**
     * Records anchors as they appear and resolves aliases against those seen so far.
     * @param _key Position of the node in its parent.
     * @param node Visited node.
     */
    Node(_key, node) {
      if (isAlias(node)) {
        const target = anchors.get(node.source);
        if (target) {
          targets.set(node, target);
        }
      } else if (node.anchor) {
        anchors.set(node.anchor, node);
      }
    },
  });
  return targets;
}

/** Flattens one parsed document into entries, expanding aliases and merge keys. */
class DocumentFlattener {
  /** Target of each alias in the document. */
  private readonly targets: Map<Alias, Node>;
  /** Collections being expanded, used to detect one that contains itself through an alias. */
  private readonly active = new Set<Node>();
  /** Entries produced so far, in source order. */
  private readonly entries: LayerEntry[] = [];
  /** Flattened key of each anchored node, where it is written. Filled before flattening starts. */
  private readonly anchorPaths = new Map<Node, string>();
  /** Nodes carrying a known tag, in flattening order. */
  readonly tags: YamlTagRecord[] = [];
  /** Flattened keys whose value was a null scalar, in flattening order. */
  readonly nullKeys: string[] = [];
  /** Mappings and sequences below the root, in flattening order. */
  readonly collections: YamlCollectionRecord[] = [];

  /**
   * Creates the flattener.
   * @param doc Document to flatten.
   * @param budget What the file may still expand to.
   * @param loc Converts a character offset to a source location.
   * @param text The file text the offsets refer to, used to locate tag tokens.
   * @param knownTags Tags to report in {@link tags}.
   */
  constructor(
    private readonly doc: Document,
    private readonly budget: ExpansionBudget,
    private readonly loc: (offset: number) => SourceLocation,
    private readonly text: string,
    private readonly knownTags: ReadonlySet<string>,
  ) {
    this.targets = resolveAliases(doc);
  }

  /**
   * Records a node's tag when it is a known one. The parser keeps no position for the tag token, so it
   * is the nearest occurrence of the tag before the node, where YAML requires node properties to be.
   * @param node Node being flattened (already dereferenced).
   * @param path Flattened key of the node.
   */
  private recordTag(node: Node, path: string): void {
    const tag = node.tag;
    if (tag === undefined || !this.knownTags.has(tag)) {
      return;
    }
    const start = startOf(node);
    const at = this.text.lastIndexOf(tag, start);
    this.tags.push({ key: path, tag, location: this.loc(at < 0 ? start : at) });
  }

  /**
   * Flattens the document.
   * @returns Its entries; none for an empty document.
   * @throws YamlLayerError When the document cannot be flattened.
   */
  run(): LayerEntry[] {
    if (isEmptyDocument(this.doc)) {
      return this.entries;
    }
    const root = this.doc.contents as Node;
    if (!isMap(root)) {
      throw new YamlLayerError('root must be a mapping', startOf(root));
    }
    this.recordAnchors(root, '', 0);
    this.flatten(root, '', 0);
    return this.entries;
  }

  /**
   * Records the flattened key of every anchored node below a node. Runs ahead of flattening because a
   * merge expands before its siblings are flattened and an inline merge source is never flattened itself,
   * yet aliases to either must still name the anchored key. Aliases are not followed, so the work is
   * linear in the size of the file, and a key is recorded even when the merge that holds it is shadowed.
   * @param node Node to walk; aliases and missing values have nothing to record.
   * @param path Flattened key of the node; empty at the root.
   * @param depth Current nesting.
   * @throws YamlLayerError When the document nests too deep or has a key with no flat form.
   */
  private recordAnchors(node: Node | null, path: string, depth: number): void {
    if (depth > MAX_NESTING) {
      throw new YamlLayerError(`YAML nests deeper than ${MAX_NESTING} levels`, node ? startOf(node) : 0);
    }
    if (node?.anchor) {
      this.anchorPaths.set(node, path);
    }
    if (isMap(node)) {
      for (const pair of node.items as Pair<Node, Node | null>[]) {
        if (!isMergeKey(pair.key)) {
          this.recordAnchors(pair.value, joinKey(path, this.keySegment(pair.key)), depth + 1);
        } else if (isSeq(pair.value)) {
          // Merge list items contribute their keys to this mapping, so they take its path, not an index.
          if (pair.value.anchor) {
            this.anchorPaths.set(pair.value, path);
          }
          for (const item of pair.value.items as Node[]) {
            this.recordAnchors(item, path, depth + 1);
          }
        } else {
          this.recordAnchors(pair.value, path, depth + 1);
        }
      }
    } else if (isSeq(node)) {
      let index = 0;
      for (const item of node.items as Node[]) {
        this.recordAnchors(item, joinKey(path, String(index++)), depth + 1);
      }
    }
  }

  /**
   * Adds one entry, located at the token that holds its value.
   * @param key Flattened key.
   * @param value Entry value.
   * @param node Node holding the value.
   * @param origin Key the value was reached from through an alias or merge key. Recorded as a reference,
   * so the merge engine keeps the value masked when that key is sensitive. Ignored when it names the entry
   * itself or the root, as for a mapping anchored directly under the `<<` it is merged by.
   * @throws YamlLayerError When the file's flattened keys grow too long.
   */
  private add(key: string, value: string | null, node: Node, origin: string | undefined): void {
    const reference = origin && origin !== key ? origin : undefined;
    this.budget.keyChars -= key.length + (reference?.length ?? 0);
    if (this.budget.keyChars < 0) {
      throw new YamlLayerError(`YAML keys total more than ${MAX_KEY_CHARS} characters when flattened`, startOf(node));
    }
    this.entries.push({
      key,
      value,
      location: this.loc(startOf(node)),
      ...(reference === undefined ? {} : { references: [reference] }),
    });
  }

  /**
   * Counts one more node against the file's limits.
   * @param node Node being expanded.
   * @param depth Current nesting.
   * @throws YamlLayerError When a limit is exceeded.
   */
  private charge(node: Node, depth: number): void {
    if (--this.budget.nodes < 0) {
      throw new YamlLayerError(`YAML expands to more than ${MAX_EXPANDED_NODES} nodes`, startOf(node));
    }
    if (depth > MAX_NESTING) {
      throw new YamlLayerError(`YAML nests deeper than ${MAX_NESTING} levels`, startOf(node));
    }
  }

  /**
   * Follows an alias to the node it refers to.
   * @param node Any node.
   * @returns The alias target, or the node itself when it is not an alias.
   * @throws YamlLayerError When the alias has no anchor or refers to a collection containing it.
   */
  private deref(node: Node): Node {
    if (!isAlias(node)) {
      return node;
    }
    const target = this.targets.get(node);
    // The alias name stays out of these messages: an unquoted password starting with `*` parses as one.
    if (!target) {
      throw new YamlLayerError('Unresolved alias', startOf(node));
    }
    if (this.active.has(target)) {
      throw new YamlLayerError('Alias refers to a collection containing it', startOf(node));
    }
    return target;
  }

  /**
   * Gets the key segment of a mapping key.
   * @param key Mapping key node.
   * @returns The segment.
   * @throws YamlLayerError When the key is not a non-null scalar, which has no flat form.
   */
  private keySegment(key: Node): string {
    const target = this.deref(key);
    if (!isScalar(target)) {
      throw new YamlLayerError('Mapping keys must be scalars', startOf(key));
    }
    if (target.value === null) {
      throw new YamlLayerError('Mapping keys must not be null', startOf(key));
    }
    return scalarValue(target);
  }

  /**
   * Lists the mappings named by a merge value: one mapping or alias, or a sequence of them.
   * @param slot The merge key and its value.
   * @returns The source mappings, highest priority first.
   * @throws YamlLayerError When a source is not a mapping.
   */
  private mergeSources(slot: MergeSlot): MergeSource[] {
    if (slot.merge === null) {
      throw new YamlLayerError('Merge sources must be mappings', startOf(slot.key));
    }
    const value = this.deref(slot.merge);
    const candidates = isSeq(value) ? (value.items as Node[]) : [slot.merge];
    // An item of an anchored sequence needs no anchor of its own: it is addressed through the sequence.
    const listPath = isSeq(value) ? this.anchorPaths.get(value) : undefined;
    return candidates.map((candidate, index) => {
      const source = this.deref(candidate);
      if (!isMap(source)) {
        throw new YamlLayerError('Merge sources must be mappings', startOf(candidate));
      }
      return { map: source, path: this.anchorPaths.get(source) ?? originBelow(listPath, String(index)) };
    });
  }

  /**
   * Lists the keys of a mapping with merge keys applied, at the position of their `<<`. Explicit keys
   * win wherever they are written, and an earlier merge source wins over a later one.
   * @param map Mapping to read; the caller has marked it as active.
   * @param path Flattened key of the mapping.
   * @param depth Current nesting.
   * @returns The effective keys.
   * @throws YamlLayerError When a key repeats or a merge cannot be applied.
   */
  private pairsOf(map: YAMLMap, path: string, depth: number): FlatPair[] {
    const seen = new Set<string>();
    const slots = (map.items as Pair<Node, Node | null>[]).map((pair): FlatPair | MergeSlot => {
      this.charge(pair.key, depth);
      if (isMergeKey(pair.key)) {
        return { key: pair.key, merge: pair.value };
      }
      const segment = this.keySegment(pair.key);
      if (seen.has(segment)) {
        throw new YamlLayerError(`Duplicate key '${joinKey(path, segment)}'`, startOf(pair.key));
      }
      seen.add(segment);
      return { segment, key: pair.key, value: pair.value };
    });

    const result: FlatPair[] = [];
    for (const slot of slots) {
      if (!('merge' in slot)) {
        result.push(slot);
        continue;
      }
      for (const { map: source, path: sourcePath } of this.mergeSources(slot)) {
        this.active.add(source);
        for (const merged of this.pairsOf(source, path, depth + 1)) {
          if (!seen.has(merged.segment)) {
            seen.add(merged.segment);
            result.push({ ...merged, origin: merged.origin ?? originBelow(sourcePath, merged.segment) });
          }
        }
        this.active.delete(source);
      }
    }
    return result;
  }

  /**
   * Adds the entries of a node and everything below it.
   * @param node Node to expand.
   * @param path Flattened key of the node; empty at the root.
   * @param depth Current nesting.
   * @param inherited Key the enclosing collection was reached from through an alias or merge key.
   * @throws YamlLayerError When the node cannot be flattened.
   */
  private flatten(node: Node, path: string, depth: number, inherited?: string): void {
    this.charge(node, depth);
    const target = this.deref(node);
    const origin = isAlias(node) ? this.anchorPaths.get(target) ?? inherited : inherited;
    this.recordTag(target, path);
    if (isMap(target)) {
      if (path) {
        this.collections.push({ key: path, kind: 'map' });
      }
      this.active.add(target);
      const pairs = this.pairsOf(target, path, depth);
      if (pairs.length === 0 && path) {
        this.add(path, null, target, origin);
      }
      for (const pair of pairs) {
        const childPath = joinKey(path, pair.segment);
        const childOrigin = pair.origin ?? originBelow(origin, pair.segment);
        if (pair.value === null) {
          this.nullKeys.push(childPath);
          this.add(childPath, '', pair.key, childOrigin);
        } else {
          this.flatten(pair.value, childPath, depth + 1, childOrigin);
        }
      }
      this.active.delete(target);
    } else if (isSeq(target)) {
      this.collections.push({ key: path, kind: 'seq' });
      this.active.add(target);
      if (target.items.length === 0) {
        this.add(path, null, target, origin);
      }
      let index = 0;
      for (const item of target.items as Node[]) {
        const segment = String(index++);
        this.flatten(item, joinKey(path, segment), depth + 1, originBelow(origin, segment));
      }
      this.active.delete(target);
    } else if (isScalar(target)) {
      if (target.value === null) {
        this.nullKeys.push(path);
      }
      this.add(path, scalarValue(target), target, origin);
    }
  }
}

/**
 * Parses a YAML file into flat `Section:Key` entries, one list per document. Plain scalars keep their
 * source text, quoted and block scalars are decoded, null and missing values become `""`, and empty
 * collections become a single entry with a `null` value. Aliases and merge keys are expanded, and their
 * entries are located at the anchored value, where it can be edited, and reference the anchored key, so
 * they stay masked when it is sensitive. A leading BOM is ignored (positions refer to the text without it).
 *
 * Keys are compared exactly, unlike JSON layers, whose case-insensitive check is a .NET rule: `A` and `a`
 * are distinct YAML keys, and the merge engine's later-entry-wins rule applies to them.
 *
 * Parser problems are reported by code only, as in JSON layers: the parser's messages quote the source,
 * and an unquoted secret on a broken line must not reach the diagnostics banner.
 * @param text File contents.
 * @param filePath Path recorded in each entry's location.
 * @param options Tags to accept and report instead of warning about them.
 * @returns Entries and diagnostics. A problem in any document yields no entries and one error; a file
 * with no content yields no entries and an `info` diagnostic.
 */
export function parseYamlLayer(text: string, filePath: string, options: YamlLayerOptions = {}): YamlLayerParseResult {
  text = stripBom(text);
  const knownTags = new Set(options.knownTags ?? []);
  const lineCounter = new LineCounter();
  // uniqueKeys is off because the parser's check is quadratic on large mappings; pairsOf checks instead.
  const parsed = parseAllDocuments(text, {
    lineCounter,
    prettyErrors: false,
    merge: true,
    uniqueKeys: false,
    customTags: [...knownTags].flatMap(identityTags),
  });
  const docs: Document[] = [...parsed];

  /**
   * Converts a character offset to a source location.
   * @param offset 0-based character offset.
   * @returns The location in this file.
   */
  const loc = (offset: number): SourceLocation => {
    const { line, col } = lineCounter.linePos(offset);
    return { filePath, line: line - 1, column: col - 1 };
  };
  /**
   * Builds the result of a file that cannot be used.
   * @param message Message shown to the user.
   * @param offset Character offset the problem refers to.
   * @returns No entries and one error.
   */
  const fileError = (message: string, offset: number): YamlLayerParseResult => ({
    entries: [],
    documents: [],
    diagnostics: [{ severity: 'error', message, location: loc(offset) }],
    tags: [],
    nullKeys: [],
    collections: [],
  });
  /**
   * Reports parser warnings as one diagnostic, because the banner has one row per diagnostic.
   * @param warnings Parser warnings.
   * @returns One warning at the first problem, or nothing when there are none.
   */
  const summarizeWarnings = (warnings: YAMLError[]): Diagnostic[] => {
    if (warnings.length === 0) {
      return [];
    }
    const more = warnings.length > 1 ? ` (and ${warnings.length - 1} more)` : '';
    return [{ severity: 'warning', message: `YAML warning: ${warnings[0].code}${more}`, location: loc(warnings[0].pos[0]) }];
  };

  const problems = 'empty' in parsed ? parsed : { errors: docs.flatMap((d) => d.errors), warnings: docs.flatMap((d) => d.warnings) };
  if (problems.errors.length > 0) {
    const first = problems.errors[0];
    return fileError(`YAML parse error: ${first.code}`, first.pos[0]);
  }
  if (docs.every(isEmptyDocument)) {
    return {
      entries: [],
      documents: docs.map(() => []),
      diagnostics: [{ severity: 'info', message: 'empty file', location: loc(0) }],
      tags: [],
      nullKeys: [],
      collections: [],
    };
  }

  try {
    const budget: ExpansionBudget = { nodes: MAX_EXPANDED_NODES, keyChars: MAX_KEY_CHARS };
    const flatteners = docs.map((doc) => new DocumentFlattener(doc, budget, loc, text, knownTags));
    const documents = flatteners.map((f) => f.run());
    return {
      entries: documents.flat(),
      documents,
      diagnostics: summarizeWarnings(problems.warnings),
      tags: flatteners.flatMap((f) => f.tags),
      nullKeys: flatteners.flatMap((f) => f.nullKeys),
      collections: flatteners.flatMap((f) => f.collections),
    };
  } catch (error) {
    if (error instanceof YamlLayerError) {
      return fileError(error.message, error.offset);
    }
    throw error;
  }
}
