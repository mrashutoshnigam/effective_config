import * as path from 'node:path';
import { parseTree, printParseErrorCode, type Node, type ParseError } from 'jsonc-parser';
import { parse as parseToml, TomlError } from 'smol-toml';
import { normalizeKey } from '../engine/keys';
import type { Diagnostic, LayerEntry, SourceLocation } from '../engine/types';
import { getLineCol, stripBom } from './jsonLayer';
import { yamlValuesSource, type ValueShape, type ValuesLayerInfo, type ValuesSourceResult } from './structuredValues';

/**
 * Largest JSON or TOML file read, in characters (1 MiB). Their parsers have no expansion limits of their
 * own, unlike the YAML reader, so an untrusted file is bounded by size.
 */
export const MAX_STRUCTURED_FILE_CHARS = 1024 * 1024;

/** Extensions {@link structuredValuesSource} reads. */
export const STRUCTURED_EXTENSIONS: readonly string[] = ['.toml', '.json', '.yaml', '.yml'];

/**
 * Builds the result of a file that cannot be used.
 * @param info Identity of the layer.
 * @param diagnostic The problem.
 * @returns An empty source and the problem.
 */
function unusable(info: ValuesLayerInfo, diagnostic: Diagnostic): ValuesSourceResult {
  return { source: { layer: { ...info, sensitive: false, entries: [] }, shapes: new Map() }, diagnostics: [diagnostic] };
}

/**
 * Joins a key prefix and a segment.
 * @param prefix Key so far; empty at the root.
 * @param segment Segment to add.
 * @returns The `:`-joined key.
 */
function join(prefix: string, segment: string): string {
  return prefix ? `${prefix}:${segment}` : segment;
}

/**
 * Reads a JSON configuration file as Viper and config-rs do: booleans and numbers as written, `null` as an
 * empty value with shape `null`, keys in their own case. (`.NET` JSON layers use `parseJsonLayer`, whose
 * values follow .NET's conversion instead.)
 * @param info Identity of the layer.
 * @param text File contents.
 * @returns The located entries, their shapes, and an error for a broken file or a root that is not an object.
 */
export function jsonValuesSource(info: ValuesLayerInfo, text: string): ValuesSourceResult {
  if (text.length > MAX_STRUCTURED_FILE_CHARS) {
    return unusable(info, { severity: 'error', message: `file is larger than ${MAX_STRUCTURED_FILE_CHARS} characters and is not read` });
  }
  text = stripBom(text);
  /**
   * Locates an offset in the file.
   * @param offset 0-based character offset.
   * @returns The location.
   */
  const loc = (offset: number): SourceLocation => ({ filePath: info.filePath, ...getLineCol(text, offset) });
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { allowTrailingComma: false, disallowComments: true });
  if (errors.length > 0) {
    return unusable(info, { severity: 'error', message: `JSON parse error: ${printParseErrorCode(errors[0].error)}`, location: loc(errors[0].offset) });
  }
  if (!root || root.type !== 'object') {
    return unusable(info, { severity: 'error', message: 'root must be an object', location: loc(root?.offset ?? 0) });
  }
  const entries: LayerEntry[] = [];
  const shapes = new Map<string, ValueShape>();
  /**
   * Adds the entries and shapes of a node and everything below it.
   * @param node Node to flatten.
   * @param key Its key; empty at the root.
   */
  const walk = (node: Node, key: string): void => {
    const children = node.children ?? [];
    if (node.type === 'object' || node.type === 'array') {
      if (key) {
        shapes.set(normalizeKey(key), node.type === 'object' ? 'map' : 'seq');
        if (children.length === 0) {
          entries.push({ key, value: null, location: loc(node.offset) });
        }
      }
      children.forEach((child, i) => {
        if (node.type === 'array') {
          walk(child, join(key, String(i)));
        } else if (child.children?.[0] && child.children[1]) {
          walk(child.children[1], join(key, String(child.children[0].value)));
        }
      });
      return;
    }
    shapes.set(normalizeKey(key), node.type === 'null' ? 'null' : 'scalar');
    const value = node.type === 'string' ? String(node.value) : node.type === 'null' ? '' : text.slice(node.offset, node.offset + node.length);
    entries.push({ key, value, location: loc(node.offset) });
  };
  walk(root, '');
  return { source: { layer: { ...info, sensitive: false, entries }, shapes }, diagnostics: [] };
}

/** Reads key paths and headers from the lines of a TOML file, which smol-toml does not locate. */
class TomlLocator {
  /** Location of each value by `:`-joined key, the first occurrence winning. */
  readonly locations = new Map<string, SourceLocation>();
  /** Current index of each array of tables, by resolved key. */
  private readonly arrayIndex = new Map<string, number>();
  /** Resolved key segments of the current table. */
  private table: string[] = [];

  /**
   * Scans a file.
   * @param text File contents (BOM removed).
   * @param filePath Path recorded in locations.
   */
  constructor(text: string, private readonly filePath: string) {
    let closer: string | undefined;
    text.split(/\r?\n/).forEach((line, lineNo) => {
      if (closer !== undefined) {
        if (line.includes(closer)) {
          closer = undefined;
        }
        return;
      }
      closer = this.scanLine(line, lineNo);
    });
  }

  /**
   * Reads one line outside a multi-line string.
   * @param line The line.
   * @param lineNo Its 0-based number.
   * @returns The closing delimiter when the line opens a multi-line string that it does not close.
   */
  private scanLine(line: string, lineNo: number): string | undefined {
    const start = line.length - line.trimStart().length;
    if (line.startsWith('[[', start)) {
      const header = readKeyPath(line, start + 2);
      if (header) {
        const prefix = this.resolve(header.segments.slice(0, -1));
        const own = join(prefix.join(':'), header.segments[header.segments.length - 1]);
        const index = (this.arrayIndex.get(own) ?? -1) + 1;
        this.arrayIndex.set(own, index);
        this.table = [...own.split(':'), String(index)];
      }
      return undefined;
    }
    if (line.startsWith('[', start)) {
      const header = readKeyPath(line, start + 1);
      if (header) {
        this.table = this.resolve(header.segments);
      }
      return undefined;
    }
    const assignment = readKeyPath(line, start);
    if (!assignment || line[assignment.end] !== '=') {
      return undefined;
    }
    let valueAt = assignment.end + 1;
    while (line[valueAt] === ' ' || line[valueAt] === '\t') {
      valueAt++;
    }
    const key = [...this.table, ...assignment.segments].join(':');
    if (!this.locations.has(key)) {
      this.locations.set(key, { filePath: this.filePath, line: lineNo, column: valueAt });
    }
    for (const delimiter of ['"""', "'''"]) {
      if (line.startsWith(delimiter, valueAt) && !line.includes(delimiter, valueAt + 3)) {
        return delimiter;
      }
    }
    return undefined;
  }

  /**
   * Resolves header names to key segments, inserting the current index after each array of tables.
   * @param names Names as written in the header.
   * @returns The resolved segments.
   */
  private resolve(names: string[]): string[] {
    const out: string[] = [];
    for (const name of names) {
      out.push(name);
      const index = this.arrayIndex.get(out.join(':'));
      if (index !== undefined) {
        out.push(String(index));
      }
    }
    return out;
  }

  /**
   * Locates an entry: its own key, else the nearest ancestor written on a line of its own (for members
   * of inline tables and items of arrays).
   * @param key The entry's `:`-joined key.
   * @returns The location, if any ancestor is located.
   */
  locate(key: string): SourceLocation | undefined {
    let at = key;
    for (;;) {
      const found = this.locations.get(at);
      if (found || !at.includes(':')) {
        return found;
      }
      at = at.slice(0, at.lastIndexOf(':'));
    }
  }
}

/**
 * Reads a TOML dotted key (bare, basic-quoted or literal-quoted segments) starting at a position.
 * @param line The line.
 * @param from Position to start at.
 * @returns The segments and the position after the key and its trailing blanks, or undefined.
 */
function readKeyPath(line: string, from: number): { segments: string[]; end: number } | undefined {
  const segments: string[] = [];
  let i = from;
  for (;;) {
    while (line[i] === ' ' || line[i] === '\t') {
      i++;
    }
    const ch = line[i];
    if (ch === '"' || ch === "'") {
      const close = line.indexOf(ch, i + 1);
      if (close < 0) {
        return undefined;
      }
      const raw = line.slice(i + 1, close);
      segments.push(ch === '"' ? raw.replace(/\\(["\\])/g, '$1') : raw);
      i = close + 1;
    } else {
      const bare = /^[A-Za-z0-9_-]+/.exec(line.slice(i));
      if (!bare) {
        return undefined;
      }
      segments.push(bare[0]);
      i += bare[0].length;
    }
    while (line[i] === ' ' || line[i] === '\t') {
      i++;
    }
    if (line[i] !== '.') {
      return { segments, end: i };
    }
    i++;
  }
}

/**
 * Writes a TOML scalar as text.
 * @param value A parsed scalar: string, number, bigint, boolean or date.
 * @returns The text; dates in their TOML (ISO 8601) form.
 */
function tomlScalar(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return String(value);
}

/**
 * Reads a TOML configuration file with `smol-toml`. Values come from the parser; locations from a line
 * scan of table headers and `key =` lines, because the parser keeps none. Parse errors report their
 * position only: the parser's message quotes the file, which may hold a secret.
 * @param info Identity of the layer.
 * @param text File contents.
 * @returns The entries, their shapes (TOML has no null), and an error for a broken or oversized file.
 */
export function tomlValuesSource(info: ValuesLayerInfo, text: string): ValuesSourceResult {
  if (text.length > MAX_STRUCTURED_FILE_CHARS) {
    return unusable(info, { severity: 'error', message: `file is larger than ${MAX_STRUCTURED_FILE_CHARS} characters and is not read` });
  }
  text = stripBom(text);
  let root: Record<string, unknown>;
  try {
    root = parseToml(text, { integersAsBigInt: 'asNeeded' });
  } catch (error) {
    if (error instanceof TomlError) {
      return unusable(info, { severity: 'error', message: 'TOML parse error', location: { filePath: info.filePath, line: error.line - 1, column: error.column - 1 } });
    }
    throw error;
  }
  const locator = new TomlLocator(text, info.filePath);
  const entries: LayerEntry[] = [];
  const shapes = new Map<string, ValueShape>();
  /**
   * Adds the entries and shapes of a value and everything below it.
   * @param value Parsed value.
   * @param key Its key; empty at the root.
   */
  const walk = (value: unknown, key: string): void => {
    const location = locator.locate(key);
    const at = location ? { location } : {};
    if (Array.isArray(value)) {
      shapes.set(normalizeKey(key), 'seq');
      if (value.length === 0) {
        entries.push({ key, value: null, ...at });
      }
      value.forEach((item, i) => walk(item, join(key, String(i))));
    } else if (typeof value === 'object' && value !== null && !(value instanceof Date)) {
      const members = Object.entries(value);
      if (key) {
        shapes.set(normalizeKey(key), 'map');
        if (members.length === 0) {
          entries.push({ key, value: null, ...at });
        }
      }
      for (const [name, member] of members) {
        walk(member, join(key, name));
      }
    } else {
      shapes.set(normalizeKey(key), 'scalar');
      entries.push({ key, value: tomlScalar(value), ...at });
    }
  };
  walk(root, '');
  return { source: { layer: { ...info, sensitive: false, entries }, shapes }, diagnostics: [] };
}

/**
 * Reads a structured configuration file with the parser its extension names.
 * @param info Identity of the layer; its `filePath` extension picks the parser.
 * @param text File contents.
 * @returns The source, or an empty one and an error for an extension in no {@link STRUCTURED_EXTENSIONS}.
 */
export function structuredValuesSource(info: ValuesLayerInfo, text: string): ValuesSourceResult {
  const extension = path.extname(info.filePath).toLowerCase();
  switch (extension) {
    case '.toml':
      return tomlValuesSource(info, text);
    case '.json':
      return jsonValuesSource(info, text);
    case '.yaml':
    case '.yml':
      return yamlValuesSource(info, text);
    default:
      return unusable(info, { severity: 'error', message: `files of type ${extension} are not read` });
  }
}
