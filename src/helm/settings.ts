import type { SettingsSource } from '../settings';

/** The Helm settings of the `effectiveConfig` section, with defaults applied. */
export interface HelmSettings {
  /** Values files applied after the dropdown's file, like `helm install -f`, relative to the chart folder. */
  valueFiles: string[];
  /** `--set` values applied last, in order, e.g. `image.tag=v2,replicaCount=3`. */
  set: string[];
}

/**
 * Reads a list of strings.
 * @param source Where the raw values come from.
 * @param key Setting key relative to the section.
 * @returns The string items of an array value, in order; `[]` for anything else.
 */
function strings(source: SettingsSource, key: string): string[] {
  const value = source.get<unknown>(key);
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * Reads the Helm settings.
 * @param source Where the raw values come from.
 * @returns The typed settings.
 */
export function readHelmSettings(source: SettingsSource): HelmSettings {
  return { valueFiles: strings(source, 'helm.valueFiles'), set: strings(source, 'helm.set') };
}
