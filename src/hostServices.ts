import * as vscode from 'vscode';
import { excludeGlob, resolveIgnored } from './discovery';
import { readSettings, type Settings, type SettingsSource } from './settings';

/** Returns a copy of `process.env` without undefined values. */
export function osEnvironment(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}

/**
 * Gives raw access to the `effectiveConfig` settings section; a language reads its own keys through
 * it, so its settings need no change to the shared {@link Settings} type.
 * @param scope Resource whose folder settings apply, for settings with `resource` scope; omitted, the
 * workspace values are read.
 * @returns A source reading the current values.
 */
export function settingsSource(scope?: vscode.Uri): SettingsSource {
  const section = vscode.workspace.getConfiguration('effectiveConfig', scope);
  return { get: <T>(key: string) => section.get<T>(key) };
}

/**
 * Reads the current extension settings with defaults applied.
 * @param scope Resource whose folder settings apply, for settings with `resource` scope; omitted, the
 * workspace values are read.
 */
export function currentSettings(scope?: vscode.Uri): Settings {
  return readSettings(settingsSource(scope));
}

/**
 * Resolves the folders skipped during project discovery.
 * @param defaults The ecosystem's own default list, used when `effectiveConfig.discovery.ignoredFolders` is empty.
 * @returns The configured list when set, else the defaults.
 */
export function ignoredFolders(defaults: readonly string[]): readonly string[] {
  return resolveIgnored(currentSettings().discovery.ignoredFolders, defaults);
}

/**
 * Finds the marker files of all ecosystems with one workspace search.
 * @param patterns Glob patterns without braces, matched at any depth.
 * @returns Absolute paths. Without `effectiveConfig.discovery.ignoredFolders` only `node_modules` is skipped, the one
 * folder every ecosystem ignores by default.
 */
export async function findMarkerFiles(patterns: readonly string[]): Promise<string[]> {
  // Rails markers lie in `config`; excluding that name here would hide all applications. The finders still check it.
  const skipped = ignoredFolders(['node_modules']).filter((f) => f.toLowerCase() !== 'config');
  const uris = await vscode.workspace.findFiles(`**/{${patterns.join(',')}}`, excludeGlob(skipped));
  return uris.map((u) => u.fsPath);
}
