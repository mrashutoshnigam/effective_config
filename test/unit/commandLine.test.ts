import { describe, it, expect } from 'vitest';
import { parseCommandLineArgs } from '../../src/sources/commandLine';

const pairs = (s: string) => parseCommandLineArgs(s).entries.map((e) => [e.key, e.value]);

describe('parseCommandLineArgs', () => {
  it('parses --k=v and quoted --k "v w" — [A:B=1, C="two words"]', () => {
    expect(pairs('--A:B=1 --C "two words"')).toEqual([['A:B', '1'], ['C', 'two words']]);
  });

  it('keeps __ in keys as typed — --D__E=3 gives key D__E (the .NET provider does not map it)', () => {
    expect(pairs('--D__E=3 --F__G v')).toEqual([['D__E', '3'], ['F__G', 'v']]);
  });

  it('parses --k v with an unquoted next token', () => {
    expect(pairs('--A v')).toEqual([['A', 'v']]);
  });

  it('treats "" as an empty string value', () => {
    expect(pairs('--A ""')).toEqual([['A', '']]);
  });

  it('keeps = inside values — --A=x=y gives x=y', () => {
    expect(pairs('--A=x=y')).toEqual([['A', 'x=y']]);
  });

  it('warns "missing value" for a trailing --k with no value', () => {
    const r = parseCommandLineArgs('--k');
    expect(r.entries).toEqual([]);
    expect(r.diagnostics).toEqual([{ severity: 'warning', message: 'missing value for argument: --k' }]);
  });

  it('takes the next token as the value even when it starts with -- — "--a --b" gives a="--b"', () => {
    const r = parseCommandLineArgs('--a --b');
    expect(r.diagnostics).toEqual([]);
    expect(pairs('--a --b')).toEqual([['a', '--b']]);
  });

  it('redacts the value of an unsupported argument — diagnostic never contains the secret', () => {
    const r = parseCommandLineArgs('/Db:Password=hunter2');
    expect(r.diagnostics[0].message).toBe('unsupported argument form: /Db:Password=***');
  });

  it('shows bare unsupported tokens as <value> — a stray secret is never echoed', () => {
    const r = parseCommandLineArgs('hunter2');
    expect(r.entries).toEqual([]);
    expect(r.diagnostics[0].message).toBe('unsupported argument form: <value>');
  });

  it('shows only the key part of a malformed -- token — "--=secret" gives "--=***"', () => {
    expect(parseCommandLineArgs('--=secret').diagnostics[0].message).toBe('unsupported argument form: --=***');
  });

  it('warns "unsupported argument form" for /x=1', () => {
    const r = parseCommandLineArgs('/x=1');
    expect(r.entries).toEqual([]);
    expect(r.diagnostics[0].severity).toBe('warning');
    expect(r.diagnostics[0].message).toBe('unsupported argument form: /x=***');
  });

  it('returns nothing for empty or whitespace input', () => {
    expect(parseCommandLineArgs('')).toEqual({ entries: [], diagnostics: [] });
    expect(parseCommandLineArgs('   ')).toEqual({ entries: [], diagnostics: [] });
  });

  it('omits location on entries', () => {
    expect(parseCommandLineArgs('--A=1').entries[0].location).toBeUndefined();
  });
});

describe('parseCommandLineArgs with switch mappings', () => {
  const MAP = { '-f': 'Feature:Enabled', '--Feat': 'Feature:Long' };

  /** Validates every form .NET maps, recorded from a real .NET 10 application. Expected: the mapped key with the given value. */
  it.each([
    ['-f 1', 'Feature:Enabled', '1'],
    ['-f=1', 'Feature:Enabled', '1'],
    ['-F=a=b', 'Feature:Enabled', 'a=b'],
    ['--feat 2', 'Feature:Long', '2'],
    ['--FEAT=2', 'Feature:Long', '2'],
    ['/feat=2', 'Feature:Long', '2'],
  ])('maps %s', (args, key, value) => {
    expect(parseCommandLineArgs(args, MAP)).toEqual({ entries: [{ key, value }], diagnostics: [] });
  });

  /** Validates that switches without a mapping keep their usual handling. Expected: --x is a key, -z is unsupported and its value stays hidden. */
  it('leaves unmapped switches alone', () => {
    const r = parseCommandLineArgs('--x=1 -z=hunter2', MAP);
    expect(r.entries).toEqual([{ key: 'x', value: '1' }]);
    expect(r.diagnostics).toEqual([{ severity: 'warning', message: 'unsupported argument form: <value>' }]);
  });

  /** Validates a mapped switch at the end of the line. Expected: a warning naming the switch, and no entry. */
  it('warns when a mapped switch has no value', () => {
    expect(parseCommandLineArgs('-f', MAP)).toEqual({
      entries: [], diagnostics: [{ severity: 'warning', message: 'missing value for argument: -f' }],
    });
  });
});
