import { normalizeKey } from '../engine/keys';
import type { Diagnostic, LayerEntry } from '../engine/types';
import type { ValueShape, ValuesSource } from '../sources/structuredValues';

/** Highest list index `--set` accepts, as Helm's `strvals.MaxIndex`. */
export const MAX_SET_INDEX = 65536;

/** A value built from `--set`: Helm's `map[string]interface{}` tree, with null kept distinct. */
type SetNode =
  | { kind: 'map'; children: Map<string, SetNode> }
  | { kind: 'seq'; items: (SetNode | undefined)[] }
  | { kind: 'scalar'; value: string }
  | { kind: 'null' };

/** One step of a `--set` path: a map key or a list index. */
type PathStep = { kind: 'key'; name: string } | { kind: 'index'; index: number };

/** One `path=value` assignment of a `--set` entry. */
interface Assignment {
  /** Where the value goes. */
  path: PathStep[];
  /** The value: a scalar, null, or a `{a,b}` list. */
  value: SetNode;
}

/** A problem in one `--set` entry; its message never quotes the entry, which may hold a secret. */
class SetSyntaxError extends Error {}

/** The `--set` layer and the problems met parsing it. */
export interface SetValuesResult {
  /** The `--set` source; an entry with a problem contributes nothing. */
  source: ValuesSource;
  /** One error per entry Helm would reject. */
  diagnostics: Diagnostic[];
}

/**
 * Reads Helm's typed value for a scalar: `null` in any case is null, anything else is kept as written,
 * since every value is shown as text.
 * @param text The scalar as written, escapes removed.
 * @returns The node.
 */
function typedValue(text: string): SetNode {
  return text.toLowerCase() === 'null' ? { kind: 'null' } : { kind: 'scalar', value: text };
}

/** Reads one `--set` entry, following Helm's `strvals` parser for the forms it supports. */
class SetEntryReader {
  /** Position of the next character. */
  private pos = 0;

  /**
   * Creates the reader.
   * @param text The entry, e.g. `image.tag=v2,hosts={a,b}`.
   */
  constructor(private readonly text: string) {}

  /**
   * Reads every assignment of the entry.
   * @returns The assignments in order.
   * @throws SetSyntaxError When Helm would reject the entry.
   */
  read(): Assignment[] {
    const assignments: Assignment[] = [];
    while (this.pos < this.text.length) {
      assignments.push(this.assignment());
      if (this.pos < this.text.length) {
        this.pos++; // the ',' that ended the value
      }
    }
    return assignments;
  }

  /**
   * Reads characters until an unescaped stop character, removing escapes.
   * @param stops Characters that end the run.
   * @returns The text read; the stop character is not consumed.
   */
  private until(stops: string): string {
    let out = '';
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      if (ch === '\\' && this.pos + 1 < this.text.length) {
        out += this.text[this.pos + 1];
        this.pos += 2;
        continue;
      }
      if (stops.includes(ch)) {
        break;
      }
      out += ch;
      this.pos++;
    }
    return out;
  }

  /**
   * Reads one `path=value` pair.
   * @returns The assignment.
   * @throws SetSyntaxError When the path or value is malformed.
   */
  private assignment(): Assignment {
    const path: PathStep[] = [];
    for (;;) {
      const name = this.until('=[,.');
      if (name === '') {
        throw new SetSyntaxError('empty key');
      }
      path.push({ kind: 'key', name });
      while (this.text[this.pos] === '[') {
        path.push({ kind: 'index', index: this.index() });
      }
      const ch = this.text[this.pos];
      if (ch === '=') {
        this.pos++;
        return { path, value: this.value() };
      }
      if (ch === '.') {
        this.pos++;
        continue;
      }
      if (ch === undefined || ch === ',') {
        throw new SetSyntaxError('key has no value');
      }
      throw new SetSyntaxError('unexpected character after a list index');
    }
  }

  /**
   * Reads a `[n]` index.
   * @returns The index.
   * @throws SetSyntaxError When it is not a non-negative integer within {@link MAX_SET_INDEX}, or `]` is missing.
   */
  private index(): number {
    this.pos++; // '['
    const close = this.text.indexOf(']', this.pos);
    if (close < 0) {
      throw new SetSyntaxError('list index is not closed with ]');
    }
    const digits = this.text.slice(this.pos, close);
    this.pos = close + 1;
    if (!/^\d+$/.test(digits)) {
      throw new SetSyntaxError('list index must be a non-negative integer');
    }
    const index = Number(digits);
    if (index > MAX_SET_INDEX) {
      throw new SetSyntaxError(`list index is above the limit of ${MAX_SET_INDEX}`);
    }
    return index;
  }

  /**
   * Reads a value: a `{a,b}` list or a scalar up to the next unescaped comma.
   * @returns The value node.
   * @throws SetSyntaxError When a list is not closed or is followed by more text.
   */
  private value(): SetNode {
    if (this.text[this.pos] !== '{') {
      return typedValue(this.until(','));
    }
    this.pos++;
    const items: SetNode[] = [];
    if (this.text[this.pos] === '}') {
      this.pos++;
    } else {
      for (;;) {
        items.push(typedValue(this.until(',}')));
        const ch = this.text[this.pos++];
        if (ch === '}') {
          break;
        }
        if (ch === undefined) {
          throw new SetSyntaxError('list is not closed with }');
        }
      }
    }
    if (this.pos < this.text.length && this.text[this.pos] !== ',') {
      throw new SetSyntaxError('unexpected text after a list');
    }
    return { kind: 'seq', items };
  }
}

/**
 * Creates the empty container a path step needs to continue into.
 * @param next The following step.
 * @returns A map for a key step, a list for an index step.
 */
function containerFor(next: PathStep): SetNode {
  return next.kind === 'key' ? { kind: 'map', children: new Map() } : { kind: 'seq', items: [] };
}

/**
 * Writes one assignment into the tree, as `strvals.ParseInto` does: intermediate values of the wrong kind
 * are replaced, lists grow to the index with null items, and the last step's value overwrites.
 * @param root The root map.
 * @param assignment The assignment.
 */
function assign(root: SetNode & { kind: 'map' }, { path, value }: Assignment): void {
  let node: SetNode = root;
  path.forEach((step, i) => {
    const next = path[i + 1];
    const wanted = next === undefined ? value : undefined;
    if (step.kind === 'key' && node.kind === 'map') {
      let child = node.children.get(step.name);
      if (wanted !== undefined) {
        node.children.set(step.name, wanted);
        return;
      }
      if (child === undefined || child.kind !== (next.kind === 'key' ? 'map' : 'seq')) {
        child = containerFor(next);
        node.children.set(step.name, child);
      }
      node = child;
    } else if (step.kind === 'index' && node.kind === 'seq') {
      while (node.items.length <= step.index) {
        node.items.push(undefined);
      }
      if (wanted !== undefined) {
        node.items[step.index] = wanted;
        return;
      }
      let child = node.items[step.index];
      if (child === undefined || child.kind !== (next.kind === 'key' ? 'map' : 'seq')) {
        child = containerFor(next);
        node.items[step.index] = child;
      }
      node = child;
    }
  });
}

/**
 * Flattens the tree into entries and shapes, depth first, a node before its children.
 * @param node Node to flatten.
 * @param key Its `:`-joined key; empty at the root.
 * @param entries Receives the entries.
 * @param shapes Receives the shapes.
 */
function flatten(node: SetNode | undefined, key: string, entries: LayerEntry[], shapes: Map<string, ValueShape>): void {
  const kind = node?.kind ?? 'null';
  if (key !== '') {
    shapes.set(normalizeKey(key), kind);
  }
  /**
   * Joins a child segment to the current key.
   * @param segment Child key or index.
   * @returns The child's key.
   */
  const below = (segment: string): string => (key === '' ? segment : `${key}:${segment}`);
  if (node?.kind === 'map') {
    if (node.children.size === 0 && key !== '') {
      entries.push({ key, value: null });
    }
    for (const [name, child] of node.children) {
      flatten(child, below(name), entries, shapes);
    }
  } else if (node?.kind === 'seq') {
    if (node.items.length === 0) {
      entries.push({ key, value: null });
    }
    node.items.forEach((item, i) => flatten(item, below(String(i)), entries, shapes));
  } else {
    entries.push({ key, value: node?.kind === 'scalar' ? node.value : '' });
  }
}

/**
 * Parses the `effectiveConfig.helm.set` entries into one `--set` layer. Helm parses every `--set` flag
 * into one map, so a later entry overwrites an earlier one and index paths in several entries fill one
 * list. Supported forms: `a.b=v`, comma-separated pairs, `{x,y}` lists, `name[n]` indexes, and `\`
 * escapes (`\.` keeps a dot in a key, `\,` a comma in a value). Values stay text; `null` in any case is
 * null, which deletes the key when the layers are coalesced.
 * @param entries The setting's entries, in order.
 * @returns The `--set` source and one error per entry Helm would reject; such an entry is skipped.
 */
export function parseSetValues(entries: readonly string[]): SetValuesResult {
  const root: SetNode & { kind: 'map' } = { kind: 'map', children: new Map() };
  const diagnostics: Diagnostic[] = [];
  entries.forEach((text, i) => {
    try {
      // Parse the whole entry before touching the tree, so a malformed pair skips the entry atomically.
      const assignments = new SetEntryReader(text).read();
      for (const assignment of assignments) {
        assign(root, assignment);
      }
    } catch (error) {
      if (!(error instanceof SetSyntaxError)) {
        throw error;
      }
      diagnostics.push({ severity: 'error', message: `effectiveConfig.helm.set entry ${i + 1}: ${error.message}` });
    }
  });
  const layerEntries: LayerEntry[] = [];
  const shapes = new Map<string, ValueShape>();
  flatten(root, '', layerEntries, shapes);
  return {
    source: { layer: { id: 'helmSet', label: '--set', kind: 'helmSet', sensitive: false, entries: layerEntries }, shapes },
    diagnostics,
  };
}
