import type { SettingsSource } from '../settings';

/** The config-rs settings of the `effectiveConfig` section, with defaults applied. */
export interface ConfigRsSettings {
  /** Config files, lowest priority first, relative to the crate folder; `{env}` is the run mode; no extension means any supported one. */
  configFiles: string[];
  /** `Environment::with_prefix`; empty reads no environment variables. */
  envPrefix: string;
  /** `Environment::prefix_separator`; empty means the separator when set, else `_`. */
  envPrefixSeparator: string;
  /** `Environment::separator`, which splits names into nested keys; empty keeps them flat. */
  envSeparator: string;
  /** Variables naming the run mode, in priority order. */
  environmentVariables: string[];
}

/** The defaults, after the config-rs hierarchical example; they must equal those in `package.json` (a test enforces this). */
export const DEFAULT_CONFIG_RS_SETTINGS: Readonly<ConfigRsSettings> = {
  configFiles: ['config/default', 'config/{env}', 'config/local'],
  envPrefix: 'APP',
  envPrefixSeparator: '',
  envSeparator: '__',
  environmentVariables: ['RUN_MODE', 'APP_ENV'],
};

/**
 * Reads the config-rs settings.
 * @param source Where the raw values come from.
 * @returns The typed settings; a value of the wrong type falls back to its default, and a list keeps its
 * string items.
 */
export function readConfigRsSettings(source: SettingsSource): ConfigRsSettings {
  const d = DEFAULT_CONFIG_RS_SETTINGS;
  /**
   * Reads a string setting.
   * @param key Key relative to the section.
   * @param fallback Default.
   * @returns The value when it is a string, else the default.
   */
  const text = (key: string, fallback: string): string => {
    const value = source.get<unknown>(key);
    return typeof value === 'string' ? value : fallback;
  };
  /**
   * Reads a list setting.
   * @param key Key relative to the section.
   * @param fallback Default.
   * @returns The string items of an array value, else a copy of the default.
   */
  const list = (key: string, fallback: readonly string[]): string[] => {
    const value = source.get<unknown>(key);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [...fallback];
  };
  return {
    configFiles: list('rust.configFiles', d.configFiles),
    envPrefix: text('rust.envPrefix', d.envPrefix),
    envPrefixSeparator: text('rust.envPrefixSeparator', d.envPrefixSeparator),
    envSeparator: text('rust.envSeparator', d.envSeparator),
    environmentVariables: list('rust.environmentVariables', d.environmentVariables),
  };
}
