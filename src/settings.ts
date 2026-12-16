import { DEFAULT_JSON_LAYERS } from './dotnet/environments';
import { EXPORT_FORMATS, type ExportFormat } from './engine/export';
import type { Diagnostic } from './engine/types';
import { MASK_SHAPES, type MaskShape } from './engine/valueShape';
import { DEFAULT_ENV_FILES, DEFAULT_ENV_NAME_VARIABLES } from './python/environments';
import { PYTHON_MARKERS } from './python/projectDiscovery';
import { DEFAULT_OS_ENV_POLICY, type OsEnvMode, type OsEnvPolicy } from './sources/osEnvPolicy';

/** Reads values of the `effectiveConfig` settings section by key relative to that section. */
export interface SettingsSource {
  /**
   * Reads one setting.
   * @param key Key relative to the `effectiveConfig` section, e.g. `python.envFiles`.
   * @returns The configured value, or undefined when none is set.
   */
  get<T>(key: string): T | undefined;
}

/** All extension settings with their defaults applied. */
export interface Settings {
  /** Glob patterns (case-insensitive) of keys whose values are masked. */
  maskPatterns: string[];
  /** Which OS environment variables the OS layer shows. */
  osEnv: OsEnvPolicy;
  /** Glob patterns (case-insensitive) of keys never masked by a pattern or value shape; secret layers stay masked. */
  unmaskPatterns: string[];
  /** Extra mask patterns by ecosystem kind (`dotnet`, `python`, `spring`, ...), added to {@link Settings.maskPatterns}. */
  maskPatternsByEcosystem: Record<string, string[]>;
  /** Value shapes that mask a value under any key; empty by default. */
  maskValueShapes: MaskShape[];
  /** Project discovery controls. */
  discovery: {
    /** Folder names skipped when looking for projects; empty keeps each ecosystem's own default list. */
    ignoredFolders: string[];
    /** Globs over workspace-relative project directories; empty includes every project. */
    include: string[];
  };
  /** Environment preselected for every project that offers it; empty keeps each provider's own default. */
  defaultEnvironment: string;
  /** Environment preselected per project name; beats {@link Settings.defaultEnvironment}. */
  defaultEnvironmentByProject: Record<string, string>;
  /** .NET specific settings. */
  dotnet: {
    /** JSON layer patterns, lowest priority first; `{env}` is the environment placeholder. */
    jsonLayers: string[];
  };
  /** Python specific settings. */
  python: {
    /** Env file patterns, lowest priority first; `{env}` is the environment placeholder. */
    envFiles: string[];
    /** When true, file layers rank above the OS and launch.json layers. */
    fileOverridesOs: boolean;
    /** Case-insensitive name prefixes that keep OS variables even when no file defines them. */
    envPrefixes: string[];
    /** Delimiter splitting variable names into key segments; empty keeps keys flat. */
    nestedDelimiter: string;
    /** Names of the variables that select the environment, in priority order. */
    environmentVariables: string[];
  };
  /** Export options. */
  export: {
    /** Format the Export quick pick offers first. */
    defaultFormat: ExportFormat;
  };
  /** Refresh options. */
  refresh: {
    /** Milliseconds without a file change before the panel re-renders. */
    debounceMs: number;
  };
  /** File watching options. */
  watch: {
    /** Globs, relative to the project folder, of extra files whose changes refresh the panel. */
    extraGlobs: string[];
  };
  /** One warning per invalid `export`, `refresh` or `watch` value; other settings fall back silently. */
  diagnostics: Diagnostic[];
}

/** Largest accepted `effectiveConfig.refresh.debounceMs`. Mirrored in `package.json`. */
export const MAX_DEBOUNCE_MS = 10000;

/** Default mask patterns (glob, case-insensitive). */
export const DEFAULT_MASK_PATTERNS: readonly string[] = ['*Password*', '*Secret*', '*Key*', '*TOKEN*', 'ConnectionStrings:*'];

/** The defaults of every setting. They must equal the defaults declared in `package.json` (a test enforces this). */
export const DEFAULT_SETTINGS: Readonly<Settings> = {
  maskPatterns: [...DEFAULT_MASK_PATTERNS],
  osEnv: { ...DEFAULT_OS_ENV_POLICY, include: [], exclude: [] },
  unmaskPatterns: [],
  maskPatternsByEcosystem: {},
  maskValueShapes: [],
  discovery: { ignoredFolders: [], include: [] },
  defaultEnvironment: '',
  defaultEnvironmentByProject: {},
  dotnet: { jsonLayers: [...DEFAULT_JSON_LAYERS] },
  python: {
    envFiles: [...DEFAULT_ENV_FILES],
    fileOverridesOs: false,
    envPrefixes: [],
    nestedDelimiter: '__',
    environmentVariables: [...DEFAULT_ENV_NAME_VARIABLES],
  },
  export: { defaultFormat: 'json' },
  refresh: { debounceMs: 200 },
  watch: { extraGlobs: [] },
  diagnostics: [],
};

/** Reads a list of strings, falling back to a copy of the default when the value is not one. */
function stringList(source: SettingsSource, key: string, fallback: readonly string[]): string[] {
  const value = source.get<unknown>(key);
  return Array.isArray(value) && value.every((v) => typeof v === 'string') ? [...(value as string[])] : [...fallback];
}

/** Reads a value of the given primitive type, falling back to the default when the type differs. */
function primitive<T extends string | boolean>(source: SettingsSource, key: string, fallback: T): T {
  const value = source.get<unknown>(key);
  return typeof value === typeof fallback ? (value as T) : fallback;
}

/** Reads the OS environment mode, falling back to the default when the value is not a known mode. */
function osEnvMode(source: SettingsSource, fallback: OsEnvMode): OsEnvMode {
  const value = source.get<unknown>('osEnv.mode');
  return value === 'filtered' || value === 'all' || value === 'none' ? value : fallback;
}

/** Reads a map of strings by name, dropping entries whose value is not a string. */
function stringMap(source: SettingsSource, key: string): Record<string, string> {
  const value = source.get<unknown>(key);
  const result: Record<string, string> = {};
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    for (const [name, v] of Object.entries(value)) {
      if (typeof v === 'string') {
        result[name] = v;
      }
    }
  }
  return result;
}

/** Reads a map of string lists by name, dropping values that are not lists and list items that are not strings. */
function listMap(source: SettingsSource, key: string): Record<string, string[]> {
  const value = source.get<unknown>(key);
  const result: Record<string, string[]> = {};
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    for (const [name, list] of Object.entries(value)) {
      if (Array.isArray(list)) {
        result[name] = list.filter((v): v is string => typeof v === 'string');
      }
    }
  }
  return result;
}

/** Reads the value shapes, dropping unknown names. */
function shapeList(source: SettingsSource, key: string): MaskShape[] {
  const value = source.get<unknown>(key);
  return Array.isArray(value) ? value.filter((v): v is MaskShape => MASK_SHAPES.includes(v as MaskShape)) : [];
}

/** Records a warning about an invalid setting; the configured value is never quoted. */
function warn(diagnostics: Diagnostic[], key: string, problem: string): void {
  diagnostics.push({ severity: 'warning', message: `Setting effectiveConfig.${key} ${problem}` });
}

/** Reads the default export format, warning and falling back to the default when it is not a known format. */
function exportFormat(source: SettingsSource, fallback: ExportFormat, diagnostics: Diagnostic[]): ExportFormat {
  const value = source.get<unknown>('export.defaultFormat');
  if (value === undefined) {
    return fallback;
  }
  if (EXPORT_FORMATS.includes(value as ExportFormat)) {
    return value as ExportFormat;
  }
  warn(diagnostics, 'export.defaultFormat', `must be one of ${EXPORT_FORMATS.join(', ')}; using ${fallback}.`);
  return fallback;
}

/** Reads the refresh delay, warning and falling back to the default when it is not an integer in range. */
function debounceMs(source: SettingsSource, fallback: number, diagnostics: Diagnostic[]): number {
  const value = source.get<unknown>('refresh.debounceMs');
  if (value === undefined) {
    return fallback;
  }
  if (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_DEBOUNCE_MS) {
    return value as number;
  }
  warn(diagnostics, 'refresh.debounceMs', `must be an integer from 0 to ${MAX_DEBOUNCE_MS}; using ${fallback}.`);
  return fallback;
}

/** Globs VS Code never matches below a folder: absolute ones, and those with a backslash or a `.` or `..` segment. */
const UNMATCHABLE_GLOB = /^\/|^[a-z]:|\\|(?:^|[/{,])\.{1,2}(?:[/},]|$)/i;

/** Reads the extra watch globs, dropping each invalid one with a warning. */
function extraGlobs(source: SettingsSource, fallback: readonly string[], diagnostics: Diagnostic[]): string[] {
  const key = 'watch.extraGlobs';
  const value = source.get<unknown>(key);
  if (value === undefined) {
    return [...fallback];
  }
  if (!Array.isArray(value)) {
    warn(diagnostics, key, 'must be a list of globs; it is ignored.');
    return [...fallback];
  }
  return value.filter((glob: unknown, i): glob is string => {
    const valid = typeof glob === 'string' && glob.trim() !== '' && !UNMATCHABLE_GLOB.test(glob);
    if (!valid) {
      warn(diagnostics, `${key}[${i}]`, "must be a glob relative to the project folder, with '/' separators and no '.' or '..' segment; it is ignored.");
    }
    return valid;
  });
}

/**
 * Lists the mask patterns of one ecosystem: the global ones plus those configured for its kind.
 * @param settings The settings.
 * @param kind Ecosystem kind of the shown project, e.g. `python`.
 * @returns The patterns, global first.
 */
export function maskPatternsFor(settings: Settings, kind: string): string[] {
  return [...settings.maskPatterns, ...(settings.maskPatternsByEcosystem[kind] ?? [])];
}

/**
 * Reads all settings, applying defaults for missing or invalid values.
 * @param source Where the raw values come from.
 * @returns A complete, typed settings object; arrays are copies the caller may mutate.
 */
export function readSettings(source: SettingsSource): Settings {
  const d = DEFAULT_SETTINGS;
  const diagnostics: Diagnostic[] = [];
  return {
    maskPatterns: stringList(source, 'maskPatterns', d.maskPatterns),
    osEnv: {
      mode: osEnvMode(source, d.osEnv.mode),
      include: stringList(source, 'osEnv.include', d.osEnv.include),
      exclude: stringList(source, 'osEnv.exclude', d.osEnv.exclude),
    },
    unmaskPatterns: stringList(source, 'unmaskPatterns', d.unmaskPatterns),
    maskPatternsByEcosystem: listMap(source, 'maskPatternsByEcosystem'),
    maskValueShapes: shapeList(source, 'maskValueShapes'),
    discovery: {
      ignoredFolders: stringList(source, 'discovery.ignoredFolders', d.discovery.ignoredFolders),
      include: stringList(source, 'discovery.include', d.discovery.include),
    },
    defaultEnvironment: primitive(source, 'defaultEnvironment', d.defaultEnvironment),
    defaultEnvironmentByProject: stringMap(source, 'defaultEnvironmentByProject'),
    dotnet: { jsonLayers: stringList(source, 'dotnet.jsonLayers', d.dotnet.jsonLayers) },
    python: {
      envFiles: stringList(source, 'python.envFiles', d.python.envFiles),
      fileOverridesOs: primitive(source, 'python.fileOverridesOs', d.python.fileOverridesOs),
      envPrefixes: stringList(source, 'python.envPrefixes', d.python.envPrefixes),
      nestedDelimiter: primitive(source, 'python.nestedDelimiter', d.python.nestedDelimiter),
      environmentVariables: stringList(source, 'python.environmentVariables', d.python.environmentVariables),
    },
    export: { defaultFormat: exportFormat(source, d.export.defaultFormat, diagnostics) },
    refresh: { debounceMs: debounceMs(source, d.refresh.debounceMs, diagnostics) },
    watch: { extraGlobs: extraGlobs(source, d.watch.extraGlobs, diagnostics) },
    diagnostics,
  };
}

/** Glob of files marking a Python project. */
export function pythonMarkerGlob(): string {
  return `**/{${PYTHON_MARKERS.join(',')}}`;
}
