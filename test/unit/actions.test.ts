import { describe, it, expect } from 'vitest';
import { copyText, exportChoices, exportText } from '../../src/panel/actions';
import { EXPORT_FORMATS } from '../../src/engine/export';
import type { MergedEntry } from '../../src/engine/types';

/** Builds a MergedEntry with the given key, value and optional sensitivity. */
function M(key: string, value: string | null, opts: { sensitive?: boolean } = {}): MergedEntry {
  const sensitive = opts.sensitive ?? false;
  return { key, value, winner: { layerId: 'base', layerLabel: 'base', layerIndex: 0, value, sensitive }, overridden: [], sensitive };
}

describe('copyText', () => {
  it('returns undefined for a masked sensitive value — caller shows the reveal hint', () => {
    expect(copyText([M('Db:Password', 'x', { sensitive: true })], 'Db:Password', 'value', new Set())).toBeUndefined();
  });

  it('returns the value of a revealed sensitive entry — path match is case-insensitive', () => {
    expect(copyText([M('Db:Password', 'x', { sensitive: true })], 'db:password', 'value', new Set(['DB:PASSWORD']))).toBe('x');
  });

  it('returns the value of a non-sensitive entry without any reveal', () => {
    expect(copyText([M('A:B', '1')], 'a:b', 'value', new Set())).toBe('1');
  });

  it('returns an empty string for a null value — section entries copy as empty', () => {
    expect(copyText([M('A', null)], 'A', 'value', new Set())).toBe('');
  });

  it('returns the key path as stored in the entry — keyPath ignores masking', () => {
    expect(copyText([M('Db:Password', 'x', { sensitive: true })], 'db:password', 'keyPath', new Set())).toBe('Db:Password');
  });

  it('converts the key to an env var name — A:B becomes A__B', () => {
    expect(copyText([M('A:B', '1')], 'A:B', 'envVarName', new Set())).toBe('A__B');
  });

  it('builds keyPath from the node path when no entry exists — section row "Logging:LogLevel" copies as given', () => {
    expect(copyText([M('Logging:LogLevel:Default', 'x')], 'Logging:LogLevel', 'keyPath', new Set())).toBe('Logging:LogLevel');
  });

  it('builds envVarName from the node path when no entry exists — section "A:B" becomes A__B', () => {
    expect(copyText([M('A:B:C', '1')], 'A:B', 'envVarName', new Set())).toBe('A__B');
  });

  it('refuses value for a section without entry — returns undefined', () => {
    expect(copyText([M('A:B:C', '1')], 'A:B', 'value', new Set())).toBeUndefined();
  });

  it('returns undefined for an unknown path', () => {
    expect(copyText([M('A:B', '1')], 'Nope', 'value', new Set())).toBeUndefined();
  });
});

describe('exportChoices', () => {
  /** Validates that each default format is offered first, always masked, so Enter never reveals secrets. */
  it.each(EXPORT_FORMATS)('offers the default format %s first, masked', (format) => {
    expect(exportChoices(format)[0]).toMatchObject({ format, revealAll: false });
  });

  /** Validates that reordering loses nothing: every format stays available masked and revealed, once each. */
  it.each(EXPORT_FORMATS)('keeps every choice exactly once when %s is the default', (format) => {
    const offered = exportChoices(format).map((c) => `${c.format} ${c.revealAll}`);
    expect(offered.sort()).toEqual(EXPORT_FORMATS.flatMap((f) => [`${f} false`, `${f} true`]).sort());
  });
});

describe('exportText', () => {
  /** Validates that flat JSON masks sensitive values unless everything is revealed. */
  it('masks sensitive values as *** in flat format unless revealAll is true', () => {
    const entries = [M('Db:Password', 'x', { sensitive: true }), M('A:B', '1')];
    expect(JSON.parse(exportText(entries, 'flat', false))).toEqual({ 'Db:Password': '***', 'A:B': '1' });
    expect(JSON.parse(exportText(entries, 'flat', true))).toEqual({ 'Db:Password': 'x', 'A:B': '1' });
  });

  it('masks sensitive values as *** in env format when revealAll is false', () => {
    expect(exportText([M('Db:Password', 'x', { sensitive: true })], 'env', false)).toBe('Db__Password=***');
  });

  it('emits sensitive values in env format when revealAll is true', () => {
    expect(exportText([M('Db:Password', 'x', { sensitive: true })], 'env', true)).toBe('Db__Password=x');
  });

  it('masks sensitive values as "***" in json format and keeps others — nested object', () => {
    const json = exportText([M('Db:Password', 'x', { sensitive: true }), M('Db:Host', 'h')], 'json', false);
    expect(JSON.parse(json)).toEqual({ Db: { Password: '***', Host: 'h' } });
  });

  it('emits sensitive values in json format when revealAll is true', () => {
    expect(JSON.parse(exportText([M('Db:Password', 'x', { sensitive: true })], 'json', true))).toEqual({ Db: { Password: 'x' } });
  });

  it('returns an empty JSON object for no entries', () => {
    expect(JSON.parse(exportText([], 'json', false))).toEqual({});
  });

  it('returns an empty string for no entries in env format', () => {
    expect(exportText([], 'env', false)).toBe('');
  });
});

describe('separator parameter', () => {
  it('envVarName uses the given separator — A:B with "_" copies A_B', () => {
    expect(copyText([M('A:B', '1')], 'A:B', 'envVarName', new Set(), '_')).toBe('A_B');
  });

  it('exportText env uses the given separator — A:B=1 exports as A_B=1', () => {
    expect(exportText([M('A:B', '1')], 'env', false, '_')).toBe('A_B=1');
  });
});
