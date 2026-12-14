import { describe, it, expect } from 'vitest';
import { DEFAULT_OS_ENV_POLICY, selectOsEnv } from '../../src/sources/osEnvPolicy';

const ALL = { PATH: '/bin', APP_NAME: 'x', APP_SECRET: 's', Logging__Level: 'Info' };
const RELEVANT = { APP_NAME: 'x', APP_SECRET: 's' };

describe('selectOsEnv', () => {
  /** Validates that the default policy returns the provider's own relevant subset unchanged (back-compat). */
  it('filtered with no globs returns the relevant variables as-is', () => {
    expect(selectOsEnv(ALL, RELEVANT, DEFAULT_OS_ENV_POLICY)).toEqual(RELEVANT);
  });

  /** Validates that include pulls extra variables from the full environment into a filtered view, case-insensitively. */
  it('filtered adds variables matching include', () => {
    const out = selectOsEnv(ALL, RELEVANT, { mode: 'filtered', include: ['path'], exclude: [] });
    expect(out).toEqual({ ...RELEVANT, PATH: '/bin' });
  });

  /** Validates that exclude removes variables even when the provider found them relevant. */
  it('filtered removes variables matching exclude', () => {
    expect(selectOsEnv(ALL, RELEVANT, { mode: 'filtered', include: [], exclude: ['*SECRET*'] })).toEqual({ APP_NAME: 'x' });
  });

  /** Validates that exclude wins when a name matches both include and exclude. */
  it('exclude beats include', () => {
    expect(selectOsEnv(ALL, RELEVANT, { mode: 'filtered', include: ['PATH'], exclude: ['PATH'] })).toEqual(RELEVANT);
  });

  /** Validates that `all` ignores relevance and returns the whole environment. */
  it('all returns every variable minus exclude', () => {
    expect(selectOsEnv(ALL, RELEVANT, { mode: 'all', include: [], exclude: ['APP_*'] })).toEqual({ PATH: '/bin', Logging__Level: 'Info' });
  });

  /** Validates that `none` yields nothing, even with include globs. */
  it('none returns an empty record', () => {
    expect(selectOsEnv(ALL, RELEVANT, { mode: 'none', include: ['*'], exclude: [] })).toEqual({});
  });
});
