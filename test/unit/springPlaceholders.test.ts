import { describe, it, expect } from 'vitest';
import { MAX_PLACEHOLDER_LENGTH, resolvePlaceholders, type PlaceholderLookup, type PlaceholderResult } from '../../src/spring/placeholders';

/**
 * Builds a lookup over a plain record; each name is its own display key.
 * @param values Raw values by name; a missing name is unresolvable.
 * @returns The lookup.
 */
const vars = (values: Record<string, string>): PlaceholderLookup => (name) => (name in values ? { value: values[name], key: name } : undefined);

/**
 * Resolves a value against a plain record.
 * @param text Value as written.
 * @param values Properties that exist.
 * @returns The resolution result.
 */
const run = (text: string, values: Record<string, string> = {}): PlaceholderResult => resolvePlaceholders(text, vars(values));

/** Validates `${name}` and `${name:default}` resolution: references, defaults, nesting, cycles and limits. */
describe('resolvePlaceholders', () => {
  /**
   * Validates a plain placeholder. Expected: text substituted, the key recorded as a reference.
   */
  it('substitutes a known property and records the reference', () => {
    expect(run('${a}-x', { a: '1' })).toEqual({ value: '1-x', references: ['a'], unresolved: [] });
  });

  /**
   * Validates defaults. Expected: a default is used when the key is missing, may itself hold a
   * placeholder, and may be empty.
   */
  it('uses defaults, nested defaults and empty defaults', () => {
    expect(run('${missing:def}').value).toBe('def');
    expect(run('${missing:${a}}', { a: '1' }).value).toBe('1');
    expect(run('${missing:}').value).toBe('');
  });

  /**
   * Validates that a looked-up value is resolved too. Expected: both keys are references, in read order.
   */
  it('resolves the looked-up value recursively', () => {
    const r = run('${a}', { a: '${b}', b: '2' });
    expect(r.value).toBe('2');
    expect(r.references).toEqual(['a', 'b']);
  });

  /**
   * Validates an unresolvable placeholder. Expected: left as written and reported by name.
   */
  it('leaves an unresolvable placeholder as written', () => {
    expect(run('${nope}')).toEqual({ value: '${nope}', references: [], unresolved: ['nope'] });
  });

  /**
   * Validates an unterminated placeholder. Expected: text kept as written, no error.
   */
  it('keeps an unterminated placeholder as written', () => {
    expect(run('${a', { a: '1' })).toEqual({ value: '${a', references: [], unresolved: [] });
  });

  /**
   * Validates that a self-referencing property ends with a cycle error, not a hang.
   */
  it('reports a self cycle', () => {
    expect(run('${a}', { a: '${a}' }).error).toBe('cycle');
  });

  /**
   * Validates a two-property cycle. Expected: error `cycle`.
   */
  it('reports a two-step cycle', () => {
    expect(run('${a}', { a: '${b}', b: '${a}' }).error).toBe('cycle');
  });

  /**
   * Validates the exponential chain `x(n)=${x(n-1)}${x(n-1)}`. Expected: error `limit`, within 100 ms.
   */
  it('stops an exponential expansion with a limit error quickly', () => {
    const values: Record<string, string> = { x0: 'v' };
    for (let i = 1; i <= 10; i++) {
      values[`x${i}`] = `\${x${i - 1}}\${x${i - 1}}`;
    }
    const start = Date.now();
    const r = run('${x10}', values);
    expect(r.error).toBe('limit');
    expect(Date.now() - start).toBeLessThan(100);
  });

  /**
   * Validates the output length bound. Expected: error `limit` and a value no longer than the bound.
   */
  it('stops when the output grows past the length limit', () => {
    const big = 'y'.repeat(MAX_PLACEHOLDER_LENGTH / 2 + 1);
    const r = run('${a}${a}', { a: big });
    expect(r.error).toBe('limit');
    expect(r.value.length).toBeLessThanOrEqual(MAX_PLACEHOLDER_LENGTH);
  });

  /**
   * Validates the nesting depth bound. Expected: a 40-deep chain gives error `limit`.
   */
  it('stops a chain deeper than the depth limit', () => {
    const values: Record<string, string> = { k0: 'v' };
    for (let i = 1; i <= 40; i++) {
      values[`k${i}`] = `\${k${i - 1}}`;
    }
    expect(run('${k40}', values).error).toBe('limit');
  });
});
