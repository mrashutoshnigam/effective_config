import * as path from 'node:path';
import type { ConfigTemplate } from '../engine/gaps';
import type { Diagnostic, Layer, LayerEntry } from '../engine/types';
import { normalizeKey, splitKey } from '../engine/keys';
import type { ConfigProvider, LayerBuild, ProjectDescription, ProjectInfo, Selection } from '../provider';
import { parseJsonLayer } from '../sources/jsonLayer';
import { envVarEntries, filterOsEnv, hostEnvVarEntries } from '../sources/envVars';
import { DEFAULT_OS_ENV_POLICY, selectOsEnv, type OsEnvPolicy } from '../sources/osEnvPolicy';
import { parseCommandLineArgs } from '../sources/commandLine';
import { parseLaunchSettings, type LaunchProfile } from './launchSettings';
import { listEnvironments } from './environments';
import type { FileSystem } from '../sources/fileSystem';
import { readFileLayers } from '../sources/fileLayers';
import type { DotnetSettings } from './settings';
import { findUserSecretsId, userSecretsPath } from './userSecrets';

/** Construction options of {@link DotnetProvider}. */
export interface DotnetProviderOptions {
  /** File system used for all reads. */
  fs: FileSystem;
  /** OS environment variables (undefined values already dropped). */
  osEnv: Record<string, string>;
  /** Which OS variables the OS layer shows; defaults to each language's own relevance filter. */
  osEnvPolicy?: OsEnvPolicy;
  /** Host platform, used to locate the user secrets file. */
  platform: NodeJS.Platform;
  /** The user's home directory. */
  homeDir: string;
  /** JSON layer patterns, lowest priority first; `{env}` is the environment placeholder. */
  jsonLayers: string[];
  /** Folder-scoped .NET settings; defaults to no switch mappings, host variables shown and user secrets loaded. */
  settings?: DotnetSettings;
}

/** Settings used when none are given: what `WebApplication.CreateBuilder` does. */
const DEFAULT_DOTNET_SETTINGS: DotnetSettings = { switchMappings: {}, hostEnvVars: true, userSecrets: true, diagnostics: [] };

/** Merge-order label of the .NET provider. */
const DOTNET_MERGE_LABEL = 'Simulated — default WebApplication.CreateBuilder order';

/** Host-facing description fields that are the same for every .NET project. */
const DOTNET_EXTRAS = { mergeLabel: DOTNET_MERGE_LABEL, envVarSeparator: '__', watchGlobs: ['appsettings*.json'] };

/** Simulates the default `WebApplication.CreateBuilder` configuration sources for a .NET project. */
export class DotnetProvider implements ConfigProvider {
  /**
   * Creates the provider.
   * @param options Environment access and layer configuration.
   */
  constructor(private readonly options: DotnetProviderOptions) {}

  /**
   * Reads and parses `Properties/launchSettings.json`.
   * @returns Profiles (empty when the file is missing) and parse diagnostics.
   */
  private async readLaunchSettings(project: ProjectInfo): Promise<{ profiles: LaunchProfile[]; diagnostics: Diagnostic[]; file: string }> {
    const file = path.join(project.dir, 'Properties', 'launchSettings.json');
    const text = await this.options.fs.readFile(file);
    if (text === undefined) {
      return { profiles: [], diagnostics: [], file };
    }
    return { ...parseLaunchSettings(text, file), file };
  }

  /** @inheritdoc */
  async describe(project: ProjectInfo): Promise<ProjectDescription> {
    const files = await this.options.fs.listDir(project.dir);
    const environments = listEnvironments(files, this.options.jsonLayers);
    const { profiles } = await this.readLaunchSettings(project);
    if (profiles.length === 0) {
      return { profiles: [], environments, profileEnvironments: {}, defaultSelection: { environment: 'Development' }, ...DOTNET_EXTRAS };
    }
    const first = profiles[0];
    return {
      profiles: profiles.map((p) => p.name),
      environments,
      profileEnvironments: Object.fromEntries(profiles.map((p) => [p.name, p.environmentName])),
      defaultSelection: { profile: first.name, environment: first.environmentName ?? 'Development' },
      ...DOTNET_EXTRAS,
    };
  }

  /**
   * Reads the keys the base JSON file leaves blank, the usual placeholder for a value set elsewhere. The base
   * file is the first layer without `{env}`, by default `appsettings.json`. Empty sections are no placeholders.
   * @param project Project to read.
   * @returns The blank keys, or undefined when there is no base file.
   */
  async readTemplate(project: ProjectInfo): Promise<ConfigTemplate | undefined> {
    const pattern = this.options.jsonLayers.find((p) => !p.includes('{env}'));
    if (pattern === undefined) {
      return undefined;
    }
    const { layers: [base] } = await readFileLayers({
      fs: this.options.fs, dir: project.dir, patterns: [pattern], environment: '', kind: 'json', parse: parseJsonLayer,
    });
    return base && { label: base.label, rule: 'blank', entries: base.entries.filter((e) => e.value?.trim() === '') };
  }

  /** @inheritdoc */
  async buildLayers(project: ProjectInfo, selection: Selection): Promise<LayerBuild> {
    const { fs, osEnv, platform, homeDir, jsonLayers, settings = DEFAULT_DOTNET_SETTINGS } = this.options;
    const layers: Layer[] = [];
    const diagnostics: Diagnostic[] = [...settings.diagnostics];
    const watchPaths: string[] = [];
    const topLevelKeys = new Set<string>();
    const addTopLevel = (entries: LayerEntry[]): void => {
      for (const e of entries) {
        topLevelKeys.add(normalizeKey(splitKey(e.key)[0]));
      }
    };

    const fileLayers = await readFileLayers({
      fs,
      dir: project.dir,
      patterns: jsonLayers,
      environment: selection.environment,
      kind: 'json',
      parse: parseJsonLayer,
    });
    diagnostics.push(...fileLayers.diagnostics);
    watchPaths.push(...fileLayers.watchPaths);
    for (const layer of fileLayers.layers) {
      addTopLevel(layer.entries);
      layers.push(layer);
    }

    const launch = await this.readLaunchSettings(project);
    watchPaths.push(launch.file, project.projectFile);
    diagnostics.push(...launch.diagnostics);

    const isDevelopment = selection.environment.toLowerCase() === 'development';
    const secrets = settings.userSecrets ? await findUserSecretsId(fs, project.projectFile) : { diagnostics: [], watchPaths: [] };
    watchPaths.push(...secrets.watchPaths);
    if (isDevelopment) {
      diagnostics.push(...secrets.diagnostics);
    }
    if (secrets.id !== undefined) {
      const secretsFile = userSecretsPath(secrets.id, platform, osEnv, homeDir);
      watchPaths.push(secretsFile);
      if (isDevelopment) {
        const text = await fs.readFile(secretsFile);
        if (text === undefined) {
          diagnostics.push({ severity: 'info', message: `User secrets file for id '${secrets.id}' not found at ${secretsFile}` });
        } else {
          const parsed = parseJsonLayer(text, secretsFile);
          diagnostics.push(...parsed.diagnostics);
          addTopLevel(parsed.entries);
          layers.push({
            id: 'userSecrets', label: 'User Secrets', kind: 'userSecrets', sensitive: true,
            filePath: secretsFile, entries: parsed.entries,
          });
        }
      }
    }

    const osFiltered = selectOsEnv(osEnv, filterOsEnv(osEnv, topLevelKeys), this.options.osEnvPolicy ?? DEFAULT_OS_ENV_POLICY);
    if (Object.keys(osFiltered).length > 0) {
      layers.push({ id: 'envOs', label: 'Environment (OS)', kind: 'envOs', sensitive: false, entries: envVarEntries(osFiltered) });
    }

    let profile: LaunchProfile | undefined;
    if (selection.profile !== undefined) {
      profile = launch.profiles.find((p) => p.name === selection.profile);
      if (!profile) {
        diagnostics.push({ severity: 'warning', message: `Launch profile '${selection.profile}' not found in launchSettings.json; ignoring it` });
      }
    }
    if (settings.hostEnvVars) {
      const entries = hostEnvVarEntries({ ...osFiltered, ...profile?.environmentVariables });
      if (entries.length > 0) {
        layers.unshift({ id: 'envHost', label: 'Environment (host, prefix removed)', kind: 'envHost', sensitive: false, entries });
      }
    }
    if (profile) {
      if (Object.keys(profile.environmentVariables).length > 0) {
        layers.push({
          id: 'envProfile', label: `Environment (launchSettings: ${profile.name})`, kind: 'envProfile',
          sensitive: false, entries: envVarEntries(profile.environmentVariables),
        });
      }
      if (profile.commandLineArgs && profile.commandLineArgs.trim() !== '') {
        const parsed = parseCommandLineArgs(profile.commandLineArgs, settings.switchMappings);
        diagnostics.push(...parsed.diagnostics);
        layers.push({
          id: 'commandLine', label: `Command line (${profile.name})`, kind: 'commandLine',
          sensitive: false, entries: parsed.entries,
        });
      }
    }

    return { layers, diagnostics, watchPaths };
  }
}
