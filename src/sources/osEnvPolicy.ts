import { globToRegExp } from '../engine/mask';

/** How the OS environment layer is populated. */
export type OsEnvMode = 'filtered' | 'all' | 'none';

/** The `effectiveConfig.osEnv.*` settings. */
export interface OsEnvPolicy {
  /** `filtered` keeps the variables a provider finds relevant, `all` every variable, `none` no OS layer. */
  mode: OsEnvMode;
  /** Case-insensitive name globs added to a `filtered` layer even when the provider finds them irrelevant. */
  include: string[];
  /** Case-insensitive name globs removed from the layer; wins over `include`. */
  exclude: string[];
}

/** The policy that preserves each provider's own filtering. */
export const DEFAULT_OS_ENV_POLICY: Readonly<OsEnvPolicy> = { mode: 'filtered', include: [], exclude: [] };

/**
 * Chooses the OS variables a provider shows in its OS layer.
 * @param all Every OS variable.
 * @param relevant The subset the provider's own rules select (used by `filtered`).
 * @param policy The user's mode and globs.
 * @returns The variables to show, in the order of `all` for added ones after `relevant` ones.
 */
export function selectOsEnv(all: Record<string, string>, relevant: Record<string, string>, policy: OsEnvPolicy): Record<string, string> {
  if (policy.mode === 'none') {
    return {};
  }
  const excluded = policy.exclude.map(globToRegExp);
  const included = policy.include.map(globToRegExp);
  const base = policy.mode === 'all'
    ? all
    : { ...relevant, ...Object.fromEntries(Object.entries(all).filter(([n]) => included.some((r) => r.test(n)))) };
  return Object.fromEntries(Object.entries(base).filter(([n]) => !excluded.some((r) => r.test(n))));
}
