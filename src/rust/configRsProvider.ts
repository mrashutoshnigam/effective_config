import * as path from 'node:path';
import { normalizeKey } from '../engine/keys';
import type { Diagnostic, LayerEntry } from '../engine/types';
import type { ConfigProvider, LayerBuild, ProjectDescription, ProjectInfo, Selection } from '../provider';
import { isSecretPattern } from '../sources/fileLayers';
import type { FileSystem } from '../sources/fileSystem';
import { structuredValuesSource } from '../sources/structuredFiles';
import { applyReplaceMerge, type ValueShape, type ValuesSource } from '../sources/structuredValues';
import type { ConfigRsSettings } from './settings';
import { DEFAULT_OS_ENV_POLICY, selectOsEnv, type OsEnvPolicy } from '../sources/osEnvPolicy';

/** Construction options of {@link ConfigRsProvider}. */
export interface ConfigRsProviderOptions {
  /** File system used for all reads. */
  fs: FileSystem;
  /** OS environment variables (undefined values already dropped). */
  osEnv: Record<string, string>;
  /** Which OS variables the OS layer shows; defaults to each language's own relevance filter. */
  osEnvPolicy?: OsEnvPolicy;
  /** The config-rs settings. */
  settings: ConfigRsSettings;
}

/** Merge label shown in the panel. */
const MERGE_LABEL = 'Simulated — config-rs (config files in order, then Environment::with_prefix)';

/** Run mode assumed when no variable names one. */
const DEFAULT_RUN_MODE = 'development';

/** Extensions this extension reads, in the order `File::with_name` is assumed to try them. */
const SUPPORTED_EXTENSIONS: readonly string[] = ['toml', 'json', 'yaml', 'yml'];

/** Further formats config-rs reads behind feature flags, noted when found. */
const OTHER_EXTENSIONS: readonly string[] = ['ini', 'ron', 'json5'];

/** How one configured file name resolved. */
interface ResolvedFile {
  /** Absolute path of the file read, if any. */
  file?: string;
  /** Paths watched for this name. */
  watch: string[];
  /** Problems found resolving it. */
  diagnostics: Diagnostic[];
}

/**
 * Simulates the hierarchical configuration config-rs builds in its documented example: each file source
 * in order (`File::with_name`, missing files skipped as with `required(false)`), then
 * `Environment::with_prefix`. Tables merge and other values replace, as config-rs's path `set` does.
 * Sources added in code beyond these are not seen.
 */
export class ConfigRsProvider implements ConfigProvider {
  /**
   * Creates the provider.
   * @param options File and environment access and the config-rs settings.
   */
  constructor(private readonly options: ConfigRsProviderOptions) {}

  /** @inheritdoc */
  async describe(project: ProjectInfo): Promise<ProjectDescription> {
    const { settings, osEnv } = this.options;
    const fixedNames = new Set(settings.configFiles.filter((p) => !p.includes('{env}')).map((p) => path.posix.basename(p.replace(/\\/g, '/')).replace(/\.[^.]+$/, '')));
    const modes = new Set<string>();
    for (const pattern of settings.configFiles.filter((p) => p.includes('{env}'))) {
      const normalized = pattern.replace(/\\/g, '/');
      const dir = path.join(project.dir, path.posix.dirname(normalized));
      const [before, after] = path.posix.basename(normalized).split('{env}');
      for (const name of await this.options.fs.listDir(dir)) {
        const ext = path.extname(name);
        const stem = name.slice(0, name.length - ext.length);
        if (stem.startsWith(before) && stem.endsWith(after) && stem.length > before.length + after.length) {
          const mode = stem.slice(before.length, stem.length - after.length);
          if (!fixedNames.has(stem) && SUPPORTED_EXTENSIONS.includes(ext.slice(1)) && !mode.includes('.')) {
            modes.add(mode);
          }
        }
      }
    }
    const fromShell = settings.environmentVariables.map((name) => osEnv[name]?.trim()).find((v) => v);
    const environment = fromShell ?? DEFAULT_RUN_MODE;
    modes.add(DEFAULT_RUN_MODE);
    modes.add(environment);
    return {
      profiles: [],
      environments: [...modes].sort((a, b) => a.localeCompare(b)),
      profileEnvironments: {},
      defaultSelection: { environment },
      mergeLabel: MERGE_LABEL,
      envVarSeparator: settings.envSeparator || '_',
      watchGlobs: ['Cargo.toml', ...settings.configFiles.map((p) => `${p.replace(/\\/g, '/').replace('{env}', '*')}*`)],
      keyStyle: 'dotted',
    };
  }

  /**
   * Resolves a configured name as `File::with_name` does: an existing extension is used as is, otherwise
   * each supported extension is tried.
   * @param project The crate.
   * @param name Configured name with `{env}` replaced.
   * @returns The file to read, the watched paths and the problems.
   */
  private async resolve(project: ProjectInfo, name: string): Promise<ResolvedFile> {
    const normalized = name.replace(/\\/g, '/');
    const full = path.join(project.dir, normalized);
    const dir = path.dirname(full);
    const base = path.basename(full);
    const names = await this.options.fs.listDir(dir);
    const ext = path.extname(base).slice(1).toLowerCase();
    if (SUPPORTED_EXTENSIONS.includes(ext) || OTHER_EXTENSIONS.includes(ext)) {
      const found = names.includes(base);
      if (found && OTHER_EXTENSIONS.includes(ext)) {
        return { watch: [full], diagnostics: [{ severity: 'info', message: `${normalized} is not read: only .toml, .json, .yaml and .yml files are` }] };
      }
      return found ? { file: full, watch: [full], diagnostics: [] } : { watch: [full], diagnostics: [{ severity: 'info', message: `${normalized} not found` }] };
    }
    const watch = SUPPORTED_EXTENSIONS.map((e) => `${full}.${e}`);
    const supported = SUPPORTED_EXTENSIONS.map((e) => `${base}.${e}`).filter((n) => names.includes(n));
    if (supported.length === 0) {
      const other = OTHER_EXTENSIONS.map((e) => `${base}.${e}`).find((n) => names.includes(n));
      const message = other
        ? `${path.posix.join(path.posix.dirname(normalized), other)} is not read: only .toml, .json, .yaml and .yml files are`
        : `${normalized} not found`;
      return { watch, diagnostics: [{ severity: 'info', message }] };
    }
    const diagnostics: Diagnostic[] = supported.length > 1
      ? [{ severity: 'warning', message: `${normalized} has several formats (${supported.join(', ')}); config-rs reads one of them, assumed ${supported[0]}` }]
      : [];
    return { file: path.join(dir, supported[0]), watch, diagnostics };
  }

  /** @inheritdoc */
  async buildLayers(project: ProjectInfo, selection: Selection): Promise<LayerBuild> {
    const { fs, settings } = this.options;
    const diagnostics: Diagnostic[] = [];
    const watchPaths = new Set<string>([project.projectFile]);
    const sources: ValuesSource[] = [];
    for (const pattern of settings.configFiles) {
      const resolved = await this.resolve(project, pattern.split('{env}').join(selection.environment));
      resolved.watch.forEach((p) => watchPaths.add(p));
      diagnostics.push(...resolved.diagnostics);
      const text = resolved.file === undefined ? undefined : await fs.readFile(resolved.file);
      if (resolved.file === undefined || text === undefined) {
        continue;
      }
      const label = path.relative(project.dir, resolved.file).replace(/\\/g, '/');
      const read = structuredValuesSource({ id: `configRsFile:${sources.length}`, label, kind: 'configRsFile', filePath: resolved.file }, text);
      diagnostics.push(...read.diagnostics);
      sources.push({ ...read.source, layer: { ...read.source.layer, sensitive: isSecretPattern(label) } });
    }
    const env = this.environmentSource();
    if (env.layer.entries.length > 0) {
      sources.push(env);
    }
    const merged = applyReplaceMerge(sources, { tool: 'config-rs', nullDeletes: false });
    return { layers: merged.layers, diagnostics: [...diagnostics, ...merged.diagnostics], watchPaths: [...watchPaths] };
  }

  /**
   * Builds the `Environment::with_prefix` source: every variable whose lower-cased name starts with the
   * lower-cased prefix and prefix separator, the rest lower-cased and split on the separator, as
   * config-rs's `Environment::collect` does.
   * @returns The source; empty when no prefix is set or no variable matches.
   */
  private environmentSource(): ValuesSource {
    const { envPrefix, envPrefixSeparator, envSeparator } = this.options.settings;
    const prefixSeparator = envPrefixSeparator || envSeparator || '_';
    const label = `Environment (${envPrefix}${prefixSeparator})`;
    const entries: LayerEntry[] = [];
    const shapes = new Map<string, ValueShape>();
    if (envPrefix !== '') {
      const pattern = `${envPrefix}${prefixSeparator}`.toLowerCase();
      for (const [name, value] of Object.entries(selectOsEnv(this.options.osEnv, this.options.osEnv, this.options.osEnvPolicy ?? DEFAULT_OS_ENV_POLICY))) {
        const lower = name.toLowerCase();
        if (!lower.startsWith(pattern) || lower.length === pattern.length) {
          continue;
        }
        const rest = lower.slice(pattern.length);
        const segments = envSeparator ? rest.split(envSeparator.toLowerCase()) : [rest];
        if (segments.some((s) => s === '')) {
          continue;
        }
        const key = segments.join(':');
        segments.forEach((_, i) => shapes.set(normalizeKey(segments.slice(0, i + 1).join(':')), i === segments.length - 1 ? 'scalar' : 'map'));
        entries.push({ key, value });
      }
    }
    return { layer: { id: 'configRsEnv', label, kind: 'envOs', sensitive: false, entries }, shapes };
  }
}
