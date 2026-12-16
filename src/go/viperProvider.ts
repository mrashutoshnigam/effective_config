import * as path from 'node:path';
import { normalizeKey } from '../engine/keys';
import type { Diagnostic, LayerEntry } from '../engine/types';
import type { ConfigProvider, LayerBuild, ProjectDescription, ProjectInfo, Selection } from '../provider';
import { parseDotenv } from '../sources/dotenv';
import type { FileSystem } from '../sources/fileSystem';
import { structuredValuesSource } from '../sources/structuredFiles';
import { applyReplaceMerge, type ValueShape, type ValuesSource } from '../sources/structuredValues';
import { parseFlagArgs } from './flags';
import { parseGoLaunchConfigs, type GoLaunchConfig } from './launchJson';
import { NO_OVERLAY } from './projectDiscovery';
import type { ViperSettings } from './settings';
import { DEFAULT_OS_ENV_POLICY, selectOsEnv, type OsEnvPolicy } from '../sources/osEnvPolicy';

/** Construction options of {@link ViperProvider}. */
export interface ViperProviderOptions {
  /** File system used for all reads. */
  fs: FileSystem;
  /** OS environment variables (undefined values already dropped). */
  osEnv: Record<string, string>;
  /** Which OS variables the OS layer shows; defaults to each language's own relevance filter. */
  osEnvPolicy?: OsEnvPolicy;
  /** The Viper settings. */
  settings: ViperSettings;
  /** Workspace folder: a second place to look for `.vscode/launch.json`, and the base of `${workspaceFolder}`. */
  workspaceRoot?: string;
}

/** Merge label shown in the panel. */
const MERGE_LABEL = 'Simulated — Viper (config file < overlay < AutomaticEnv < flags)';

/** Extensions this extension reads, in Viper's search order. */
const SUPPORTED_EXTENSIONS: readonly string[] = ['json', 'toml', 'yaml', 'yml'];

/** Every extension Viper's `ReadInConfig` searches, in its order (`SupportedExts` in `viper.go`). */
const VIPER_EXTENSIONS: readonly string[] = [...SUPPORTED_EXTENSIONS, 'properties', 'props', 'prop', 'hcl', 'tfvars', 'dotenv', 'env', 'ini'];

/** Where `ReadInConfig` found the config file, if anywhere. */
interface ConfigSearch {
  /** Absolute path of a readable config file. */
  file?: string;
  /** Name of a config file Viper would read first but this extension cannot. */
  unsupported?: string;
  /** Every path a readable config file could have, watched for creation. */
  candidates: string[];
}

/** A launch.json and the Go configurations in it. */
interface LaunchFile {
  /** The configurations. */
  configs: GoLaunchConfig[];
  /** Problems met reading it. */
  diagnostics: Diagnostic[];
  /** Every launch.json path checked. */
  candidates: string[];
}

/** An environment variable: its value, and where it is written when a file sets it. */
type Variable = Pick<LayerEntry, 'value' | 'location'>;

/**
 * Indexes plain variables by name.
 * @param vars Values by name.
 * @returns The variables, without locations.
 */
function variables(vars: Record<string, string>): Map<string, Variable> {
  return new Map(Object.entries(vars).map(([name, value]) => [name, { value }]));
}

/**
 * Builds a source of scalar values, as environment variables and flags supply them.
 * @param id Layer id.
 * @param label Layer label.
 * @param kind Layer kind.
 * @param entries The values.
 * @returns The source; every key is a scalar and its ancestors are maps.
 */
function scalarSource(id: string, label: string, kind: string, entries: LayerEntry[]): ValuesSource {
  const shapes = new Map<string, ValueShape>();
  for (const { key } of entries) {
    const norm = normalizeKey(key);
    for (let at = norm.indexOf(':'); at >= 0; at = norm.indexOf(':', at + 1)) {
      shapes.set(norm.slice(0, at), 'map');
    }
    shapes.set(norm, 'scalar');
  }
  return { layer: { id, label, kind, sensitive: false, entries }, shapes };
}

/**
 * Simulates the settings a Viper-based Go program sees: the file `ReadInConfig` finds, an optional
 * `{configName}.{env}.{ext}` overlay merged as `MergeInConfig` does, `AutomaticEnv` for every key of the
 * config, and the flags of the selected launch configuration (`BindPFlags` keys flags by name). Maps
 * merge and lists replace, as Viper's `mergeMaps` does. Defaults and `Set` calls live in code and are
 * not seen.
 */
export class ViperProvider implements ConfigProvider {
  /**
   * Creates the provider.
   * @param options File and environment access and the Viper settings.
   */
  constructor(private readonly options: ViperProviderOptions) {}

  /**
   * Searches the config file as `ReadInConfig` does: each config path in order, each extension in Viper's
   * order, the first existing file winning.
   * @param project The module.
   * @returns The file found, or the unsupported one Viper would read, and every candidate path.
   */
  private async findConfig(project: ProjectInfo): Promise<ConfigSearch> {
    const { configName, configPaths } = this.options.settings;
    const candidates: string[] = [];
    for (const configPath of configPaths) {
      const dir = path.join(project.dir, configPath);
      const names = await this.options.fs.listDir(dir);
      candidates.push(...SUPPORTED_EXTENSIONS.map((ext) => path.join(dir, `${configName}.${ext}`)));
      for (const ext of VIPER_EXTENSIONS) {
        const name = `${configName}.${ext}`;
        if (names.includes(name)) {
          return SUPPORTED_EXTENSIONS.includes(ext) ? { file: path.join(dir, name), candidates } : { unsupported: name, candidates };
        }
      }
    }
    return { candidates };
  }

  /**
   * Lists the overlay environments next to a config file.
   * @param configFile The config file.
   * @returns Each `X` of `{configName}.X.{ext}`, sorted.
   */
  private async overlays(configFile: string): Promise<string[]> {
    const prefix = `${this.options.settings.configName}.`;
    const found = new Set<string>();
    for (const name of await this.options.fs.listDir(path.dirname(configFile))) {
      const ext = path.extname(name).slice(1);
      if (name.startsWith(prefix) && SUPPORTED_EXTENSIONS.includes(ext)) {
        const env = name.slice(prefix.length, name.length - ext.length - 1);
        if (env !== '' && !env.includes('.')) {
          found.add(env);
        }
      }
    }
    return [...found].sort((a, b) => a.localeCompare(b));
  }

  /**
   * Reads the Go configurations of the module's `.vscode/launch.json`, else the workspace folder's.
   * @param project The module.
   * @returns The configurations of the first launch.json found.
   */
  private async readLaunch(project: ProjectInfo): Promise<LaunchFile> {
    const root = this.options.workspaceRoot ?? project.dir;
    const candidates = [...new Set([project.dir, root])].map((dir) => path.join(dir, '.vscode', 'launch.json'));
    for (const file of candidates) {
      const text = await this.options.fs.readFile(file);
      if (text !== undefined) {
        return { ...parseGoLaunchConfigs(text, file, root), candidates };
      }
    }
    return { configs: [], diagnostics: [], candidates };
  }

  /** @inheritdoc */
  async describe(project: ProjectInfo): Promise<ProjectDescription> {
    const launch = await this.readLaunch(project);
    const config = await this.findConfig(project);
    const profiles = launch.configs.map((c) => c.name);
    return {
      profiles,
      environments: [NO_OVERLAY, ...(config.file ? await this.overlays(config.file) : [])],
      profileEnvironments: Object.fromEntries(profiles.map((p) => [p, NO_OVERLAY])),
      defaultSelection: profiles.length > 0 ? { profile: profiles[0], environment: NO_OVERLAY } : { environment: NO_OVERLAY },
      mergeLabel: MERGE_LABEL,
      envVarSeparator: '_',
      watchGlobs: [
        'go.mod',
        '.vscode/launch.json',
        ...this.options.settings.configPaths.map((p) => path.posix.join(p.replace(/\\/g, '/'), `${this.options.settings.configName}.*`)),
      ],
      keyStyle: 'dotted',
    };
  }

  /** @inheritdoc */
  async buildLayers(project: ProjectInfo, selection: Selection): Promise<LayerBuild> {
    const { fs, settings } = this.options;
    const diagnostics: Diagnostic[] = [];
    const config = await this.findConfig(project);
    const launch = await this.readLaunch(project);
    diagnostics.push(...launch.diagnostics);
    const watchPaths = new Set<string>([project.projectFile, ...config.candidates, ...launch.candidates]);
    const sources: ValuesSource[] = [];

    if (config.unsupported) {
      diagnostics.push({ severity: 'info', message: `Viper reads ${config.unsupported} first; ${path.extname(config.unsupported)} files are not read here` });
    } else if (!config.file) {
      diagnostics.push({ severity: 'info', message: `no config file ${settings.configName}.{${SUPPORTED_EXTENSIONS.join(',')}} in ${settings.configPaths.join(', ')}` });
    }
    const configFiles = config.file ? [config.file] : [];
    if (config.file && selection.environment !== NO_OVERLAY) {
      const dir = path.dirname(config.file);
      const names = await fs.listDir(dir);
      const overlay = SUPPORTED_EXTENSIONS.map((ext) => `${settings.configName}.${selection.environment}.${ext}`).find((n) => names.includes(n));
      SUPPORTED_EXTENSIONS.forEach((ext) => watchPaths.add(path.join(dir, `${settings.configName}.${selection.environment}.${ext}`)));
      if (overlay) {
        configFiles.push(path.join(dir, overlay));
      } else {
        const base = path.relative(project.dir, config.file).replace(/\\/g, '/');
        diagnostics.push({ severity: 'error', message: `overlay ${settings.configName}.${selection.environment}.{${SUPPORTED_EXTENSIONS.join(',')}} not found next to ${base}` });
      }
    }
    for (const [index, filePath] of configFiles.entries()) {
      const text = await fs.readFile(filePath);
      if (text === undefined) {
        continue;
      }
      const label = path.relative(project.dir, filePath).replace(/\\/g, '/');
      const read = structuredValuesSource({ id: `viperConfig:${index}`, label, kind: 'viperConfig', filePath }, text);
      diagnostics.push(...read.diagnostics);
      sources.push(read.source);
    }

    const profile = launch.configs.find((c) => c.name === selection.profile);
    const envFile = profile ? await this.readEnvFile(profile, diagnostics, watchPaths) : new Map<string, Variable>();
    const keys = this.settingKeys(sources);
    sources.push(scalarSource('viperEnvOs', 'Environment (OS)', 'envOs', this.envEntries(keys, variables(this.osVariables()))));
    if (profile) {
      const source = scalarSource('viperEnvFile', `Env file (launch.json: ${profile.name})`, 'envFile', this.envEntries(keys, envFile));
      sources.push({ ...source, layer: { ...source.layer, filePath: profile.envFile } });
      sources.push(scalarSource('viperEnvProfile', 'launch.json env', 'envProfile', this.envEntries(keys, variables(profile.env))));
    }
    const flags = parseFlagArgs(profile?.args ?? []).map((f): LayerEntry => ({ key: f.name.split('.').join(':'), value: f.value }));
    sources.push(scalarSource('viperFlags', 'Flags (launch.json args)', 'commandLine', flags));

    const merged = applyReplaceMerge(sources.filter((s) => s.layer.entries.length > 0), { tool: 'Viper', nullDeletes: false });
    return { layers: merged.layers, diagnostics: [...diagnostics, ...merged.diagnostics], watchPaths: [...watchPaths] };
  }

  /**
   * Applies the OS environment policy; Viper reads a variable only by a key's derived name, so `all` and
   * `include` add nothing here while `none` and `exclude` hide variables.
   * @returns The OS variables the policy lets through.
   */
  private osVariables(): Record<string, string> {
    const { osEnv, osEnvPolicy = DEFAULT_OS_ENV_POLICY } = this.options;
    return selectOsEnv(osEnv, osEnv, osEnvPolicy);
  }

  /**
   * Reads the `envFile` of a launch configuration.
   * @param profile The configuration.
   * @param diagnostics Receives a note for a missing `envFile`.
   * @param watchPaths Receives the `envFile` path.
   * @returns The file's variables by name, without those an empty variable in `env` replaces: Viper skips empty
   * variables, so the file's value would wrongly win.
   */
  private async readEnvFile(profile: GoLaunchConfig, diagnostics: Diagnostic[], watchPaths: Set<string>): Promise<Map<string, Variable>> {
    const vars = new Map<string, Variable>();
    if (profile.envFile) {
      watchPaths.add(profile.envFile);
      const text = await this.options.fs.readFile(profile.envFile);
      if (text === undefined) {
        diagnostics.push({ severity: 'info', message: `envFile of '${profile.name}' not found` });
      } else {
        for (const entry of parseDotenv(text, profile.envFile).entries) {
          if (profile.env[entry.name] !== '') {
            vars.set(entry.name, { value: entry.value, location: entry.location });
          }
        }
      }
    }
    return vars;
  }

  /**
   * Lists the keys `AutomaticEnv` can override: every key of the config files that is not a map and
   * not inside a list, as `AllKeys` reports them.
   * @param sources The config sources.
   * @returns Keys in the spelling of the first file that writes them.
   */
  private settingKeys(sources: ValuesSource[]): string[] {
    const spelled = new Map<string, string>();
    for (const { layer } of sources) {
      for (const { key } of layer.entries) {
        const segments = key.split(':');
        segments.forEach((_, i) => {
          const prefix = segments.slice(0, i + 1).join(':');
          if (!spelled.has(normalizeKey(prefix))) {
            spelled.set(normalizeKey(prefix), prefix);
          }
        });
      }
    }
    const keys: string[] = [];
    for (const [norm, written] of spelled) {
      const shapes = sources.map((s) => s.shapes.get(norm)).filter((s) => s !== undefined);
      const insideList = norm.split(':').some((_, i, all) => i < all.length - 1 && sources.some((s) => s.shapes.get(all.slice(0, i + 1).join(':')) === 'seq'));
      if (shapes.length > 0 && shapes[shapes.length - 1] !== 'map' && !insideList) {
        keys.push(written);
      }
    }
    return keys;
  }

  /**
   * Finds the variables `AutomaticEnv` reads for the keys: prefix and key upper-cased, `.` replaced by
   * the key replacer. Empty values are skipped, as `AllowEmptyEnv` is off by default.
   * @param keys Setting keys (`:`-separated).
   * @param vars The variables to look in.
   * @returns One entry per key whose variable is set.
   */
  private envEntries(keys: string[], vars: ReadonlyMap<string, Variable>): LayerEntry[] {
    const { envPrefix, envKeyReplacer } = this.options.settings;
    const entries: LayerEntry[] = [];
    for (const key of keys) {
      const dotted = key.split(':').join('.');
      let name = (envPrefix ? `${envPrefix}_${dotted}` : dotted).toUpperCase();
      if (envKeyReplacer) {
        name = name.split('.').join(envKeyReplacer);
      }
      const variable = vars.get(name);
      if (variable && variable.value !== '') {
        entries.push({ key, ...variable });
      }
    }
    return entries;
  }
}
