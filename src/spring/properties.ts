import type { Diagnostic, SourceLocation } from '../engine/types';
import { stripBom } from '../sources/jsonLayer';

/** One property as written: raw name (not split), decoded value, location of the value's first character. */
export interface RawProperty {
  /** Property name with escapes decoded; not split into segments. */
  name: string;
  /** Value with continuation lines joined and escapes decoded. */
  value: string;
  /** 0-based position of the value's first character (where it would start, for an empty value). */
  location: SourceLocation;
}

/** Result of {@link parseProperties}. */
export interface PropertiesParseResult {
  /** Documents split on `#---` / `!---` lines; a file without separators is one document. */
  documents: RawProperty[][];
  /** Problems found; messages never contain values. */
  diagnostics: Diagnostic[];
}

/** A character of a logical line together with its physical position. */
interface PositionedChar {
  /** The character as written (escapes not yet decoded). */
  ch: string;
  /** 0-based physical line. */
  line: number;
  /** 0-based physical column. */
  column: number;
}

/**
 * Tells whether a character is whitespace in the `java.util.Properties` sense (space, tab or form feed).
 * @param c A single character.
 * @returns True for space, tab and form feed.
 */
const isWs = (c: string): boolean => c === ' ' || c === '\t' || c === '\f';

/**
 * Decodes the character after a backslash (java.util.Properties rules).
 * @param chars Positioned characters of the logical line.
 * @param i Index of the character after the backslash.
 * @returns The decoded text (may be empty for an invalid `\\u` escape), plus the next index.
 */
function decodeEscape(chars: PositionedChar[], i: number): { text: string; next: number } {
  const c = chars[i].ch;
  if (c === 't') return { text: '\t', next: i + 1 };
  if (c === 'n') return { text: '\n', next: i + 1 };
  if (c === 'r') return { text: '\r', next: i + 1 };
  if (c === 'f') return { text: '\f', next: i + 1 };
  if (c === 'u') {
    const hex = chars.slice(i + 1, i + 5).map((p) => p.ch).join('');
    if (/^[0-9a-fA-F]{4}$/.test(hex)) return { text: String.fromCharCode(parseInt(hex, 16)), next: i + 5 };
    return { text: '', next: i + 1 };
  }
  return { text: c, next: i + 1 };
}

/**
 * Decodes the escape that starts at a backslash and reports an invalid `\\u` escape.
 * @param chars Positioned characters of the logical line.
 * @param i Index of the backslash; the next character must exist.
 * @param diagnostics Receives a warning for an invalid unicode escape (never quoting the text).
 * @param filePath Path recorded in the warning's location.
 * @returns The decoded text and the index after the escape.
 */
function decodeEscapeAt(chars: PositionedChar[], i: number, diagnostics: Diagnostic[], filePath: string): { text: string; next: number } {
  const decoded = decodeEscape(chars, i + 1);
  if (decoded.text === '' && chars[i + 1].ch === 'u') {
    diagnostics.push({ severity: 'warning', message: 'Invalid unicode escape', location: { filePath, line: chars[i].line, column: chars[i].column } });
  }
  return decoded;
}

/**
 * Parses `.properties` text with line/column provenance, following the `java.util.Properties`
 * line rules (`=`, `:` or whitespace separators, `#`/`!` comments, backslash continuations,
 * `\\uXXXX` and `\\t\\n\\r\\f` escapes) and Spring Boot's `OriginTrackedPropertiesLoader`, which
 * additionally splits a file into documents on lines consisting of `#---` or `!---`
 * (source: spring-boot `OriginTrackedPropertiesLoader`, `isDocumentDivider`).
 *
 * Deliberate difference: Spring reads the file as ISO-8859-1, whereas `FileSystem` hands us
 * UTF-8 text, so non-ASCII characters are taken as UTF-8. CRLF, CR and LF all end a line and a
 * leading BOM is ignored, so positions refer to the physical lines of the original file.
 * @param text File contents.
 * @param filePath Path recorded in locations.
 * @returns Documents of properties (repeated names kept in order) and diagnostics. A backslash
 * at end of file and an invalid `\\u` escape each yield a `warning` without quoting any value.
 */
export function parseProperties(text: string, filePath: string): PropertiesParseResult {
  const lines = stripBom(text).split(/\r\n|\n|\r/);
  const diagnostics: Diagnostic[] = [];
  const documents: RawProperty[][] = [[]];
  /**
   * Builds a source location in the parsed file.
   * @param line 0-based physical line.
   * @param column 0-based physical column.
   * @returns The location.
   */
  const loc = (line: number, column: number): SourceLocation => ({ filePath, line, column });

  let lineNo = 0;
  while (lineNo < lines.length) {
    const startLine = lineNo;
    const raw = lines[lineNo++];
    if (/^[#!]---\s*$/.test(raw)) {
      documents.push([]);
      continue;
    }
    let start = 0;
    while (start < raw.length && isWs(raw[start])) start++;
    if (start === raw.length || raw[start] === '#' || raw[start] === '!') continue;

    // Build the logical line, joining continuation lines (an odd run of trailing backslashes).
    const chars: PositionedChar[] = [];
    let current = raw;
    let currentLine = startLine;
    let from = start;
    for (;;) {
      let slashes = 0;
      while (slashes < current.length && current[current.length - 1 - slashes] === '\\') slashes++;
      const continues = slashes % 2 === 1;
      const end = continues ? current.length - 1 : current.length;
      for (let c = from; c < end; c++) chars.push({ ch: current[c], line: currentLine, column: c });
      if (!continues) break;
      if (lineNo >= lines.length) {
        diagnostics.push({
          severity: 'warning',
          message: 'Backslash at end of file; the last line continues nothing',
          location: loc(currentLine, current.length - 1),
        });
        break;
      }
      current = lines[lineNo++];
      currentLine = lineNo - 1;
      from = 0;
      while (from < current.length && isWs(current[from])) from++;
    }

    if (chars.length === 0) continue;

    // Key: up to the first unescaped separator character.
    let name = '';
    let i = 0;
    while (i < chars.length) {
      const c = chars[i].ch;
      if (c === '\\' && i + 1 < chars.length) {
        const d = decodeEscapeAt(chars, i, diagnostics, filePath);
        name += d.text;
        i = d.next;
      } else if (c === '=' || c === ':' || isWs(c)) {
        break;
      } else {
        name += c;
        i++;
      }
    }
    while (i < chars.length && isWs(chars[i].ch)) i++;
    if (i < chars.length && (chars[i].ch === '=' || chars[i].ch === ':')) i++;
    while (i < chars.length && isWs(chars[i].ch)) i++;

    const last = chars[chars.length - 1];
    const location = i < chars.length ? loc(chars[i].line, chars[i].column) : loc(last.line, last.column + 1);

    let value = '';
    while (i < chars.length) {
      if (chars[i].ch === '\\' && i + 1 < chars.length) {
        const d = decodeEscapeAt(chars, i, diagnostics, filePath);
        value += d.text;
        i = d.next;
      } else {
        value += chars[i].ch;
        i++;
      }
    }
    documents[documents.length - 1].push({ name, value, location });
  }
  return { documents, diagnostics };
}
