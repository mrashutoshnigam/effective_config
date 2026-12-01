import { describe, it, expect } from 'vitest';
import { jsonValuesSource, MAX_STRUCTURED_FILE_CHARS, structuredValuesSource, tomlValuesSource } from '../../src/sources/structuredFiles';
import type { ValuesLayerInfo } from '../../src/sources/structuredValues';

/**
 * Builds the identity of a test layer.
 * @param file File name, also the label.
 * @returns The layer identity.
 */
const info = (file: string): ValuesLayerInfo => ({ id: file, label: file, kind: 'test', filePath: `/p/${file}` });

describe('tomlValuesSource', () => {
  /**
   * Validates TOML values and their shapes. Expected: tables flatten to `:` keys, values are written as
   * TOML spells them (lower-case booleans, numbers without `_`, big integers exact, dates in ISO form),
   * arrays and empty tables keep their shape, and the layer carries its identity.
   */
  it('flattens tables, arrays and scalars with shapes', () => {
    const toml = [
      'title = "app"',
      'debug = true',
      'big = 9007199254740993',
      'count = 1_000',
      'day = 1979-05-27',
      'ports = [80, 443]',
      'empty = {}',
      '',
      '[database]',
      'host = "db.local"',
      '',
      '[[servers]]',
      'name = "a"',
      '[[servers]]',
      'name = "b"',
      '',
    ].join('\n');
    const { source, diagnostics } = tomlValuesSource(info('config.toml'), toml);
    expect(diagnostics).toEqual([]);
    expect(source.layer).toMatchObject({ id: 'config.toml', label: 'config.toml', kind: 'test', sensitive: false, filePath: '/p/config.toml' });
    expect(source.layer.entries.map((e) => [e.key, e.value])).toEqual([
      ['title', 'app'], ['debug', 'true'], ['big', '9007199254740993'], ['count', '1000'], ['day', '1979-05-27'],
      ['ports:0', '80'], ['ports:1', '443'], ['empty', null],
      ['database:host', 'db.local'],
      ['servers:0:name', 'a'], ['servers:1:name', 'b'],
    ]);
    expect(source.shapes.get('ports')).toBe('seq');
    expect(source.shapes.get('empty')).toBe('map');
    expect(source.shapes.get('servers:1')).toBe('map');
    expect(source.shapes.get('database:host')).toBe('scalar');
  });

  /**
   * Validates provenance found by the line scan. Expected: each value located at its value token, under
   * its table header and array-table index, including dotted and quoted keys; an inline-table member
   * and an array item fall back to the key that holds them.
   */
  it('locates values under table headers, array tables, dotted and quoted keys', () => {
    const toml = [
      'a.b = 1',
      '"x.y" = 2',
      'inline = { k = 3 }',
      'list = [',
      '  4,',
      ']',
      '[t]',
      'v = 5',
      '[[arr]]',
      'n = 6',
      '[[arr]]',
      'n = 7',
      '[arr.sub]',
      'm = 8',
      's = """',
      'fake = 9',
      '"""',
      '',
    ].join('\n');
    const { source } = tomlValuesSource(info('c.toml'), toml);
    const at = (key: string) => {
      const loc = source.layer.entries.find((e) => e.key === key)?.location;
      return loc ? [loc.line, loc.column] : undefined;
    };
    expect(at('a:b')).toEqual([0, 6]);
    expect(at('x.y')).toEqual([1, 8]);
    expect(at('inline:k')).toEqual([2, 9]);
    expect(at('list:0')).toEqual([3, 7]);
    expect(at('t:v')).toEqual([7, 4]);
    expect(at('arr:0:n')).toEqual([9, 4]);
    expect(at('arr:1:n')).toEqual([11, 4]);
    expect(at('arr:1:sub:m')).toEqual([13, 4]);
    expect(at('arr:1:sub:s')).toEqual([14, 4]);
    expect(source.layer.entries.some((e) => e.key.endsWith('fake'))).toBe(false);
  });

  /**
   * Validates errors. Expected: a parse error reports only its position, never the parser's message,
   * which quotes the file; an oversized file is refused; both give an empty layer.
   */
  it('reports parse errors by position only and refuses oversized files', () => {
    const broken = tomlValuesSource(info('c.toml'), 'password = "hunter2\n');
    expect(broken.source.layer.entries).toEqual([]);
    expect(broken.diagnostics).toEqual([{ severity: 'error', message: 'TOML parse error', location: { filePath: '/p/c.toml', line: 0, column: 19 } }]);
    expect(JSON.stringify(broken.diagnostics)).not.toContain('hunter2');
    const huge = tomlValuesSource(info('c.toml'), `a = "${'x'.repeat(MAX_STRUCTURED_FILE_CHARS)}"`);
    expect(huge.diagnostics.map((d) => d.message)).toEqual([`file is larger than ${MAX_STRUCTURED_FILE_CHARS} characters and is not read`]);
  });
});

describe('jsonValuesSource', () => {
  /**
   * Validates JSON as Viper and config-rs read it, unlike .NET's JSON layers. Expected: booleans stay
   * lower-case, numbers keep their text, null is an empty value with shape `null`, keys keep their case,
   * and values are located.
   */
  it('flattens JSON with lower-case booleans, nulls and shapes', () => {
    const { source, diagnostics } = jsonValuesSource(info('config.json'), '{"Server": {"port": 8080, "tls": false}, "tags": ["a"], "none": null, "obj": {}}');
    expect(diagnostics).toEqual([]);
    expect(source.layer.entries.map((e) => [e.key, e.value])).toEqual([
      ['Server:port', '8080'], ['Server:tls', 'false'], ['tags:0', 'a'], ['none', ''], ['obj', null],
    ]);
    expect([...source.shapes]).toEqual([
      ['server', 'map'], ['server:port', 'scalar'], ['server:tls', 'scalar'], ['tags', 'seq'], ['tags:0', 'scalar'], ['none', 'null'], ['obj', 'map'],
    ]);
    expect(source.layer.entries[0].location).toEqual({ filePath: '/p/config.json', line: 0, column: 20 });
  });

  /**
   * Validates errors. Expected: a parse error by code and position, and a root that is not an object
   * rejected, each with an empty layer.
   */
  it('reports parse errors and a non-object root', () => {
    expect(jsonValuesSource(info('c.json'), '{"a": }').diagnostics[0].message).toBe('JSON parse error: ValueExpected');
    expect(jsonValuesSource(info('c.json'), '[1]').diagnostics[0].message).toBe('root must be an object');
  });
});

describe('structuredValuesSource', () => {
  /**
   * Validates dispatch by extension. Expected: `.toml`, `.json`, `.yaml` and `.yml` read by their
   * parser; anything else is an error naming the extension.
   */
  it('picks the parser from the file extension', () => {
    expect(structuredValuesSource({ ...info('a.toml') }, 'x = 1').source.layer.entries[0].value).toBe('1');
    expect(structuredValuesSource({ ...info('a.json') }, '{"x": true}').source.layer.entries[0].value).toBe('true');
    expect(structuredValuesSource({ ...info('a.yml') }, 'x: 2').source.layer.entries[0].value).toBe('2');
    expect(structuredValuesSource({ ...info('a.ini') }, 'x=1').diagnostics).toEqual([{ severity: 'error', message: 'files of type .ini are not read' }]);
  });
});
