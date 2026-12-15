import * as path from 'node:path';
import { mergeLayers } from '../engine/merge';
import type { Diagnostic, Layer, LayerEntry } from '../engine/types';
import type { ConfigProvider, LayerBuild, ProjectDescription, ProjectInfo, Selection } from '../provider';
import { parseDotenv, type DotenvEntry } from '../sources/dotenv';
import type { FileSystem } from '../sources/fileSystem';
import { describeConfigData, loadConfigData } from './configData';
import { configAppliesTo, configProfiles, parseJavaLaunchConfigs, type JavaLaunchConfig } from './launchJson';
import { resolvePlaceholders } from './placeholders';
import { WATCH_GLOBS } from './locations';
import { parseProfileList } from './profiles';
import { DEFAULT_OS_ENV_POLICY, selectOsEnv, type OsEnvPolicy } from '../sources/osEnvPolicy';
import { unsimulatedEnvKey, unsimulatedPropertyKey, type UnsimulatedKey } from './unsimulated';
import { parsePropertyName, SpringKeyRegistry } from './springKeys';

/** Construction options of {@link SpringProvider}. */
export interface SpringProviderOptions {
  /** File system used for all reads. */
  fs: FileSystem;
  /** OS environment variables (undefined values already dropped). */
  osEnv: Record<string, string>;
  /** Which OS variables the OS layer shows; defaults to each language's own relevance filter. */
  osEnvPolicy?: OsEnvPolicy;
  /** Workspace folder whose `.vscode/launch.json` is read; undefined means no launch configurations. */
  workspaceFolder: string | undefined;
}

/** Merge label shown in the panel. */
const MERGE_LABEL = 'Simulated — Spring Boot 2.4+ default config data order';

/**
 * Builds a non-sensitive layer whose id equals its kind.
 * @param kind Layer kind, also used as the id.
 * @param label Label shown in the panel.
 * @param entries The layer's entries.
 * @returns The layer.
 */
function layer(kind: string, label: string, entries: LayerEntry[]): Layer {
  return { id: kind, label, kind, sensitive: false, entries };
}

/** Matches environment variables Spring reads for itself (`SPRING_*`), which are always shown. */
const SPRING_ENV_VAR = /^SPRING_/i;

/** JVM properties a placeholder may name that this simulation does not provide. */
const JVM_PROPERTY = /^(?:user|java|os|file)\.|^line\.separator$/;

/** The launch configurations that apply to one project. */
interface LaunchInfo {
  /** Absolute path of `launch.json`, or undefined without a workspace folder. */
  file: string | undefined;
  /** Applicable Java configurations in source order. */
  configs: JavaLaunchConfig[];
  /** Parse problems. */
  diagnostics: Diagnostic[];
}

/** A parsed `envFile` of a launch configuration. */
interface EnvFile {
  /** Absolute path of the file. */
  path: string;
  /** Assignments in source order. */
  entries: DotenvEntry[];
}

/**
 * Simulates the Spring Boot 2.4+ environment of a project. The profile picker lists the Java launch
 * configurations of `launch.json` and the environment picker is the active-profile list.
 */
export class SpringProvider implements ConfigProvider {
  /**
   * Creates the provider.
   * @param options File system, OS environment and workspace folder.
   */
  constructor(private readonly options: SpringProviderOptions) {}

  /**
   * Reads the Java launch configurations that apply to a project.
   * @param project Project being read.
   * @returns The configurations, the file read and parse diagnostics.
   */
  private async readLaunch(project: ProjectInfo): Promise<LaunchInfo> {
    const { fs, osEnv, workspaceFolder } = this.options;
    if (workspaceFolder === undefined) {
      return { file: undefined, configs: [], diagnostics: [] };
    }
    const file = path.join(workspaceFolder, '.vscode', 'launch.json');
    const text = await fs.readFile(file);
    if (text === undefined) {
      return { file, configs: [], diagnostics: [] };
    }
    const parsed = parseJavaLaunchConfigs(text, file, { workspaceFolder, osEnv });
    return { file, configs: parsed.configs.filter((c) => configAppliesTo(c, project)), diagnostics: parsed.diagnostics };
  }

  /** @inheritdoc */
  async describe(project: ProjectInfo): Promise<ProjectDescription> {
    const launch = await this.readLaunch(project);
    const data = await describeConfigData({ fs: this.options.fs, projectDir: project.dir, workingDir: project.dir });
    const profileEnvironments: Record<string, string | undefined> = {};
    for (const config of launch.configs) {
      profileEnvironments[config.name] = configProfiles(config);
    }
    const first = launch.configs[0];
    const environment = [first && configProfiles(first), this.options.osEnv.SPRING_PROFILES_ACTIVE, data.baseActive]
      .find((list) => list !== undefined && parseProfileList(list).length > 0) ?? 'default';
    return {
      profiles: launch.configs.map((c) => c.name),
      environments: data.profiles,
      profileEnvironments,
      defaultSelection: first ? { profile: first.name, environment } : { environment },
      mergeLabel: MERGE_LABEL,
      envVarSeparator: '_',
      watchGlobs: [...WATCH_GLOBS],
      keyStyle: 'spring',
    };
  }

  /** @inheritdoc */
  async buildLayers(project: ProjectInfo, selection: Selection): Promise<LayerBuild> {
    const { fs, osEnv } = this.options;
    const launch = await this.readLaunch(project);
    const diagnostics: Diagnostic[] = [...launch.diagnostics];
    const watchPaths: string[] = [];
    if (launch.file !== undefined) {
      watchPaths.push(launch.file);
    }
    watchPaths.push(project.projectFile);

    let config: JavaLaunchConfig | undefined;
    if (selection.profile !== undefined) {
      config = launch.configs.find((c) => c.name === selection.profile);
      if (!config) {
        diagnostics.push({ severity: 'warning', message: `Launch configuration '${selection.profile}' not found in launch.json; ignoring it` });
      }
    }

    const envFile = config === undefined ? undefined : await this.readEnvFile(config, diagnostics, watchPaths);
    const externalIncludes = this.externalValues(config, envFile, 'spring.profiles.include', 'SPRING_PROFILES_INCLUDE').flatMap(parseProfileList);

    const registry = new SpringKeyRegistry();
    const data = await loadConfigData(
      {
        fs,
        projectDir: project.dir,
        workingDir: config?.cwd ?? project.dir,
        registry,
        externalIncludes,
      },
      parseProfileList(selection.environment),
    );
    diagnostics.push(...data.diagnostics);
    watchPaths.push(...data.watchPaths);
    const layers: Layer[] = [...data.layers];

    const os = this.osLayers(registry);
    layers.push(os.shown);
    if (config) {
      layers.push(...this.launchLayers(config, envFile, registry));
    }
    this.noteUnsimulated(config, envFile, new Set(data.notedKeys), diagnostics);
    this.resolveAll(layers, registry, os, diagnostics);

    return { layers: layers.filter((l) => l.entries.length > 0), diagnostics, watchPaths };
  }

  /**
   * Builds the OS environment layer from the variables relevant to the file keys: those that are a known
   * key's env form, share its first `_` token, or start with `SPRING_`. Placeholders add more later.
   * @param registry Keys registered from the config files.
   * @returns The layer the user's policy shows, and the relevant one placeholders resolve from.
   */
  private osLayers(registry: SpringKeyRegistry): { shown: Layer; relevant: Layer } {
    const { osEnv, osEnvPolicy = DEFAULT_OS_ENV_POLICY } = this.options;
    const relevant = Object.fromEntries(Object.entries(osEnv)
      .filter(([name]) => registry.matchEnvVar(name) !== undefined || registry.sharesTopLevel(name) || SPRING_ENV_VAR.test(name)));
    const toLayer = (vars: Record<string, string>): Layer =>
      layer('envOs', 'Environment (OS)', Object.entries(vars).map(([name, value]): LayerEntry => ({ key: registry.envVarKey(name), value })));
    return { relevant: toLayer(relevant), shown: toLayer(selectOsEnv(osEnv, relevant, osEnvPolicy)) };
  }

  /**
   * Reads and parses the `envFile` of a launch configuration.
   * @param config Selected configuration.
   * @param diagnostics Receives a warning for a missing file and the parser's problems.
   * @param watchPaths Receives the env file path.
   * @returns The parsed file, or undefined when the configuration has none or it is missing.
   */
  private async readEnvFile(config: JavaLaunchConfig, diagnostics: Diagnostic[], watchPaths: string[]): Promise<EnvFile | undefined> {
    if (config.envFile === undefined) {
      return undefined;
    }
    watchPaths.push(config.envFile);
    const text = await this.options.fs.readFile(config.envFile);
    if (text === undefined) {
      diagnostics.push({ severity: 'warning', message: `envFile not found: ${config.envFile}` });
      return undefined;
    }
    const parsed = parseDotenv(text, config.envFile);
    diagnostics.push(...parsed.diagnostics);
    return { path: config.envFile, entries: parsed.entries };
  }

  /**
   * Reads a Spring property from every source outside the config files, in Spring's precedence order
   * (highest first): command line, system properties, launch `env`, `envFile`, OS environment.
   * @param config Selected configuration, if any.
   * @param envFile Its parsed `envFile`, if any.
   * @param property Property name, e.g. `spring.profiles.include`.
   * @param envName Its environment variable form, e.g. `SPRING_PROFILES_INCLUDE`.
   * @returns The values of the sources that set it, highest priority first.
   */
  private externalValues(config: JavaLaunchConfig | undefined, envFile: EnvFile | undefined, property: string, envName: string): string[] {
    const fromFile = envFile?.entries.filter((e) => e.name === envName).pop()?.value;
    const { osEnv } = this.options;
    return [
      config?.commandLine[property],
      config?.systemProperties[property],
      config?.env[envName],
      fromFile,
      Object.hasOwn(osEnv, envName) ? osEnv[envName] : undefined,
    ].filter((v): v is string => v !== undefined);
  }

  /**
   * Builds the layers of a launch configuration, lowest priority first: `envFile`, `env`, system
   * properties, command line. Empty ones are dropped by the caller.
   * @param config Selected configuration.
   * @param envFile Its parsed `envFile`, if any.
   * @param registry Key registry.
   * @returns The layers.
   */
  private launchLayers(config: JavaLaunchConfig, envFile: EnvFile | undefined, registry: SpringKeyRegistry): Layer[] {
    const layers: Layer[] = [];
    if (envFile !== undefined) {
      layers.push({
        ...layer('envFile', `Env file (launch.json: ${config.name})`, envFile.entries.map((e): LayerEntry => ({ key: registry.envVarKey(e.name), value: e.value, location: e.location }))),
        sensitive: path.basename(envFile.path).toLowerCase().includes('secret'),
        filePath: envFile.path,
      });
    }
    layers.push(
      layer('envProfile', `Environment (launch.json: ${config.name})`, Object.entries(config.env).map(([name, value]): LayerEntry => ({ key: registry.envVarKey(name), value }))),
      layer('systemProperties', `System properties (${config.name})`, Object.entries(config.systemProperties).map(([k, value]): LayerEntry => ({ key: registry.register(parsePropertyName(k)), value }))),
      layer('commandLine', `Command line (${config.name})`, Object.entries(config.commandLine).map(([k, value]): LayerEntry => ({ key: registry.register(parsePropertyName(k)), value }))),
    );
    return layers;
  }

  /**
   * Adds one info per key this simulation does not follow (`spring.config.*`, legacy `spring.profiles`,
   * `SPRING_APPLICATION_JSON`) that is set outside the config files: OS environment, launch `env`,
   * `envFile`, system properties or command line. Keys already noted for a config file are skipped, so each
   * key is noted once overall; messages never quote values.
   * @param config Selected configuration, if any.
   * @param envFile Its parsed `envFile`, if any.
   * @param noted Display names already noted; extended with the new ones.
   * @param diagnostics Receives the notes.
   */
  private noteUnsimulated(config: JavaLaunchConfig | undefined, envFile: EnvFile | undefined, noted: Set<string>, diagnostics: Diagnostic[]): void {
    const found: Array<UnsimulatedKey | undefined> = [
      ...Object.keys(this.options.osEnv).map(unsimulatedEnvKey),
      ...Object.keys(config?.env ?? {}).map(unsimulatedEnvKey),
      ...(envFile?.entries ?? []).map((e) => unsimulatedEnvKey(e.name)),
      ...Object.keys(config?.systemProperties ?? {}).map((k) => unsimulatedPropertyKey(parsePropertyName(k))),
      ...Object.keys(config?.commandLine ?? {}).map((k) => unsimulatedPropertyKey(parsePropertyName(k))),
    ];
    for (const key of found) {
      if (key !== undefined && !noted.has(key.display)) {
        noted.add(key.display);
        diagnostics.push({ severity: 'info', message: key.message });
      }
    }
  }

  /**
   * Resolves placeholders in the winning contribution of every key. A key's other contributions keep
   * their raw text. Placeholders resolve from the relevant OS variables whatever the policy shows, then
   * fall back to the unfiltered OS environment; a variable found there is added to the OS layer unless
   * the policy hides it.
   * @param layers All layers, lowest priority first; winning entries are replaced in place.
   * @param registry Key registry.
   * @param os The shown OS layer, which receives variables read only by placeholders, and the relevant one.
   * @param diagnostics Receives unresolved-placeholder, cycle and limit notes; messages never quote values.
   */
  private resolveAll(layers: Layer[], registry: SpringKeyRegistry, os: { shown: Layer; relevant: Layer }, diagnostics: Diagnostic[]): void {
    const merged = mergeLayers(layers, []);
    const byKey = new Map(mergeLayers(layers.map((l) => (l === os.shown ? os.relevant : l)), []).map((m) => [m.key.toLowerCase(), m]));
    const { osEnv, osEnvPolicy = DEFAULT_OS_ENV_POLICY } = this.options;
    const osKeys = new Set(os.shown.entries.map((e) => e.key.toLowerCase()));
    /** Last entry index per lower-cased key, for each layer; built once instead of scanning per placeholder. */
    const lastIndex = layers.map((layer) => new Map(layer.entries.map((e, i) => [e.key.toLowerCase(), i])));
    /**
     * Looks a placeholder name up in the merged result, then in the unfiltered OS environment.
     * @param name Placeholder name.
     * @returns The raw value and display key, or undefined.
     */
    const lookup = (name: string): { value: string; key: string } | undefined => {
      const display = registry.lookup(name);
      const hit = display === undefined ? undefined : byKey.get(display.toLowerCase());
      if (hit?.value !== null && hit !== undefined) {
        return { value: hit.value, key: hit.key };
      }
      const raw = Object.hasOwn(osEnv, name) ? osEnv[name] : undefined;
      if (raw === undefined) {
        return undefined;
      }
      const key = registry.envVarKey(name);
      const read = { [name]: raw };
      if (!osKeys.has(key.toLowerCase()) && Object.hasOwn(selectOsEnv(read, read, osEnvPolicy), name)) {
        osKeys.add(key.toLowerCase());
        os.shown.entries.push({ key, value: raw });
      }
      return { value: raw, key };
    };

    for (const entry of merged) {
      const value = entry.winner.value;
      if (value === null || !value.includes('${')) {
        continue;
      }
      const result = resolvePlaceholders(value, lookup);
      const location = entry.winner.location;
      if (result.error) {
        diagnostics.push({
          severity: 'error',
          message: result.error === 'cycle'
            ? `Placeholder cycle in '${entry.key}'; the value is left as written`
            : `Placeholder limits exceeded in '${entry.key}'; the value is left as written`,
          location,
        });
        continue;
      }
      const unresolved = result.unresolved.filter((n) => !JVM_PROPERTY.test(n));
      if (unresolved.length > 0) {
        diagnostics.push({ severity: 'warning', message: `Unresolved placeholder in '${entry.key}'`, location });
      }
      if (unresolved.length < result.unresolved.length) {
        diagnostics.push({ severity: 'info', message: `A JVM system property read by '${entry.key}' is not simulated`, location });
      }
      const layer = layers[entry.winner.layerIndex];
      const at = lastIndex[entry.winner.layerIndex].get(entry.key.toLowerCase())!;
      const written = layer.entries[at];
      layer.entries[at] = {
        ...written,
        value: result.value,
        ...(result.references.length > 0 ? { references: result.references } : {}),
      };
    }
  }
}
