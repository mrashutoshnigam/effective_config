import { describe, it, expect } from 'vitest';
import { parseProperties } from '../../src/spring/properties';

/** Path recorded in the locations of parsed properties. */
const P = '/p/application.properties';

/** Parses `text` and returns the entries of the first document. */
const first = (text: string) => parseProperties(text, P).documents[0];

/**
 * Validates the `.properties` parser seam: `parseProperties(text, filePath)` returns documents of
 * raw properties with the 0-based location of each value, plus value-free diagnostics.
 */
describe('parseProperties', () => {
  /** Validates the three java.util.Properties separators; expects names a,b,c with values 1,2,3. */
  it('parses key=value, key: value and key value separators', () => {
    const e = first('a=1\nb: 2\nc 3\n');
    expect(e.map((p) => [p.name, p.value])).toEqual([['a', '1'], ['b', '2'], ['c', '3']]);
  });

  /** Validates value provenance; expects line 0 / column 6 for 'x.y = hello' and column 2 for an empty value. */
  it('records the 0-based location of the value', () => {
    expect(first('x.y = hello')[0].location).toEqual({ filePath: P, line: 0, column: 6 });
    expect(first('k=')[0].location).toEqual({ filePath: P, line: 0, column: 2 });
  });

  /** Validates comment handling; expects only the real entries to remain. */
  it('skips # and ! comments and blank lines', () => {
    const e = first('# c\n! d\n\n  # indented\na=1\n');
    expect(e.map((p) => p.name)).toEqual(['a']);
  });

  /** Validates continuation lines; expects 'k=a\\\n   b' to give value 'ab'. */
  it('joins continuation lines and drops leading whitespace of the next line', () => {
    const e = first('k=a\\\n   b');
    expect(e[0].value).toBe('ab');
  });

  /** Validates escapes; expects \\u0041\\t\\=x to decode to 'A<tab>=x' and an escaped separator to stay in the key. */
  it('decodes escapes', () => {
    expect(first('k=\\u0041\\t\\=x')[0].value).toBe('A\t=x');
    const e = first('a\\=b=c')[0];
    expect([e.name, e.value]).toEqual(['a=b', 'c']);
  });

  /** Validates document separators; expects three documents from two separator lines. */
  it('splits documents on #--- and !--- lines', () => {
    const r = parseProperties('a=1\n#---\nb=2\n!---\nc=3', P);
    expect(r.documents.map((d) => d.map((p) => p.name))).toEqual([['a'], ['b'], ['c']]);
  });

  /** Validates that a repeated name keeps both entries in order (later wins on merge). */
  it('keeps repeated names in order', () => {
    expect(first('a=1\na=2').map((p) => p.value)).toEqual(['1', '2']);
  });

  /** Validates Review Focus 1; expects b at line 1 column 2 with value '22' (no CR, BOM ignored). */
  it('keeps locations right with CRLF and a BOM', () => {
    const e = first('﻿a=1\r\nb=22\r\n');
    expect(e[0].location).toMatchObject({ line: 0, column: 2 });
    expect(e[1].value).toBe('22');
    expect(e[1].location).toEqual({ filePath: P, line: 1, column: 2 });
  });

  /** Validates a dangling backslash at EOF; expects one warning and no quoted value in its message. */
  it('reports a dangling backslash at end of file as a warning without quoting the value', () => {
    const r = parseProperties('k=secret\\', P);
    expect(r.diagnostics).toHaveLength(1);
    expect(r.diagnostics[0].severity).toBe('warning');
    expect(r.diagnostics[0].message).not.toContain('secret');
  });
});
