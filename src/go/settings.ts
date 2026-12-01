import type { SettingsSource } from '../settings';

/** The Viper settings of the `effectiveConfig` section, with defaults applied. */
export interface ViperSettings {
  /** Config file name without extension, as `viper.SetConfigName`. */
  configName: string;
  /** Folders searched in order, relative to the module folder, as `viper.AddConfigPath`. */
  configPaths: string[];
  /** `viper.SetEnvPrefix`; empty for none. */
  envPrefix: string;
  /** Text replacing `.` in variable names, as `viper.SetEnvKeyReplacer`; empty for no replacer. */
  envKeyReplacer: string;
}

/** The defaults; they must equal the defaults declared in `package.json` (a test enforces this). */
export const DEFAULT_VIPER_SETTINGS: Readonly<ViperSettings> = {
  configName: 'config',
  configPaths: ['.', 'config'],
  envPrefix: '',
  envKeyReplacer: '_',
};

/**
 * Reads the Viper settings.
 * @param source Where the raw values come from.
 * @returns The typed settings; a value of the wrong type falls back to its default, and a list keeps
 * its string items.
 */
export function readViperSettings(source: SettingsSource): ViperSettings {
  const d = DEFAULT_VIPER_SETTINGS;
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
  const paths = source.get<unknown>('go.viper.configPaths');
  return {
    configName: text('go.viper.configName', d.configName),
    configPaths: Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [...d.configPaths],
    envPrefix: text('go.viper.envPrefix', d.envPrefix),
    envKeyReplacer: text('go.viper.envKeyReplacer', d.envKeyReplacer),
  };
}
