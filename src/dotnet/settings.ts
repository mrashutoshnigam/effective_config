import type { Diagnostic } from '../engine/types';
import type { SettingsSource } from '../settings';

/** The `effectiveConfig.dotnet` settings that may differ per folder. */
export interface DotnetSettings {
  /** Configuration key by command-line switch, as passed to `AddCommandLine(args, switchMappings)`. */
  switchMappings: Record<string, string>;
  /** Whether `ASPNETCORE_` and `DOTNET_` variables also appear without their prefix, as the host loads them. */
  hostEnvVars: boolean;
  /** Whether the application loads user secrets in Development. */
  userSecrets: boolean;
  /** Warnings about invalid settings. */
  diagnostics: Diagnostic[];
}

/**
 * Reads the folder-scoped .NET settings. Toggles that are not booleans fall back to true. Switch mappings .NET
 * would reject (no leading `-`, or repeated in another case) or that have no key are skipped with a warning.
 * @param source Where the raw values come from.
 * @returns The settings and the warnings.
 */
export function readDotnetSettings(source: SettingsSource): DotnetSettings {
  const switchMappings: Record<string, string> = {};
  const diagnostics: Diagnostic[] = [];
  const warn = (message: string): void => {
    diagnostics.push({ severity: 'warning', message: `effectiveConfig.dotnet.switchMappings${message}` });
  };
  const configured = source.get<unknown>('dotnet.switchMappings');
  const raw = configured === undefined ? {} : configured;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    warn(': expected an object such as {"-f": "Feature:Enabled"}; it is ignored');
  } else {
    const seen = new Set<string>();
    for (const [name, key] of Object.entries(raw)) {
      if (!name.startsWith('-')) {
        warn(`['${name}']: a switch must start with - or --; it is ignored`);
      } else if (typeof key !== 'string' || key === '') {
        warn(`['${name}']: expected a configuration key; it is ignored`);
      } else if (seen.has(name.toLowerCase())) {
        warn(`['${name}']: the switch is already mapped in another case; it is ignored`);
      } else {
        seen.add(name.toLowerCase());
        switchMappings[name] = key;
      }
    }
  }
  return {
    switchMappings,
    hostEnvVars: source.get<unknown>('dotnet.hostEnvVars') !== false,
    userSecrets: source.get<unknown>('dotnet.userSecrets') !== false,
    diagnostics,
  };
}
