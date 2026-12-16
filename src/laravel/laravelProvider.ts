import * as path from 'node:path';
import type { ConfigTemplate } from '../engine/gaps';
import type { Diagnostic } from '../engine/types';
import type { ConfigProvider, LayerBuild, ProjectDescription, ProjectInfo, Selection } from '../provider';
import { DOTENV_WATCH_GLOBS } from '../sources/dotenvEnvironments';
import { DotenvProviderBase, type DotenvProviderOptions, type ProcessEnvironment } from '../sources/dotenvProviderBase';
import { readEnvExample } from '../sources/envExample';
import type { FileSystem } from '../sources/fileSystem';
import type { OsEnvPolicy } from '../sources/osEnvPolicy';
import { UNSET_ENVIRONMENT } from './projectDiscovery';

/** Construction options of {@link LaravelProvider}. */
export interface LaravelProviderOptions {
  /** File system used for all reads. */
  fs: FileSystem;
  /** OS environment variables (undefined values already dropped). */
  osEnv: Record<string, string>;
  /** Which OS variables the OS layer shows; defaults to each language's own relevance filter. */
  osEnvPolicy?: OsEnvPolicy;
}

/** Merge label shown in the panel. */
const MERGE_LABEL = 'Simulated — Laravel (.env, or .env.{APP_ENV} instead when it exists; OS variables win)';

/** The variable that names Laravel's environment and picks its env file. */
const APP_ENV = 'APP_ENV';

/** Cached configuration that makes Laravel skip `.env`, relative to the project folder. */
const CONFIG_CACHE = path.join('bootstrap', 'cache', 'config.php');

/** `.env.X` names that are templates, not environments. */
const NOT_ENVIRONMENTS = new Set(['example', 'sample', 'template', 'dist']);

/** Reads one chosen env file with the shared dotenv machinery, under a simulated shell `APP_ENV`. */
class LaravelFileReader extends DotenvProviderBase {
  /**
   * Creates the reader.
   * @param options Options whose `envFiles` holds the one file Laravel loads.
   * @param appEnv The simulated shell `APP_ENV`, or undefined when the shell sets none.
   */
  constructor(options: DotenvProviderOptions, private readonly appEnv: string | undefined) {
    super(options);
  }

  /** Not used: {@link LaravelProvider} describes the project. */
  async describe(): Promise<ProjectDescription> {
    throw new Error('LaravelFileReader only builds layers');
  }

  /**
   * Adds the simulated shell `APP_ENV` above the OS, so it wins over the file as the shell's would.
   * @returns The OS variables plus `APP_ENV`, and its layer.
   */
  protected async readProcessEnvironment(): Promise<ProcessEnvironment> {
    const vars = this.osVars();
    if (this.appEnv === undefined) {
      return { vars, layers: [], diagnostics: [], watchPaths: [] };
    }
    vars.set(APP_ENV, this.appEnv);
    return {
      vars,
      layers: [{ id: 'laravelShellAppEnv', label: 'Shell APP_ENV', kind: 'envProfile', sensitive: false, entries: [{ key: APP_ENV, value: this.appEnv }] }],
      diagnostics: [],
      watchPaths: [],
    };
  }
}

/**
 * Simulates how Laravel loads its environment (`Illuminate\Foundation\Bootstrap\LoadEnvironmentVariables`):
 * exactly one env file, `.env.{APP_ENV}` when the shell sets `APP_ENV` and that file exists
 * (`checkForSpecificEnvironmentFile`), else `.env`; phpdotenv's immutable repository lets OS variables win.
 * The environment dropdown is the shell's `APP_ENV`.
 */
export class LaravelProvider implements ConfigProvider {
  /**
   * Creates the provider.
   * @param options Environment access.
   */
  constructor(private readonly options: LaravelProviderOptions) {}

  /** @inheritdoc */
  async describe(project: ProjectInfo): Promise<ProjectDescription> {
    const names = await this.options.fs.listDir(project.dir);
    const environments = names
      .filter((n) => n.startsWith('.env.') && !NOT_ENVIRONMENTS.has(n.slice(5).toLowerCase()))
      .map((n) => n.slice(5))
      .sort((a, b) => a.localeCompare(b));
    const shell = this.options.osEnv[APP_ENV]?.trim();
    return {
      profiles: [],
      environments: [UNSET_ENVIRONMENT, ...environments],
      profileEnvironments: {},
      defaultSelection: { environment: shell ? shell : UNSET_ENVIRONMENT },
      mergeLabel: MERGE_LABEL,
      envVarSeparator: '__',
      watchGlobs: [...DOTENV_WATCH_GLOBS, CONFIG_CACHE.replace(/\\/g, '/')],
    };
  }

  /** @inheritdoc */
  readTemplate(project: ProjectInfo): Promise<ConfigTemplate | undefined> {
    return readEnvExample(this.options, project.dir);
  }

  /** @inheritdoc */
  async buildLayers(project: ProjectInfo, selection: Selection): Promise<LayerBuild> {
    const { fs, osEnv, osEnvPolicy } = this.options;
    const appEnv = selection.environment === UNSET_ENVIRONMENT ? undefined : selection.environment;
    const names = await fs.listDir(project.dir);
    const specific = appEnv === undefined ? undefined : `.env.${appEnv}`;
    const file = specific !== undefined && names.includes(specific) ? specific : '.env';
    const reader = new LaravelFileReader(
      { fs, osEnv, osEnvPolicy, envFiles: [file], fileOverridesOs: false, envPrefixes: [], nestedDelimiter: '', environmentVariables: [APP_ENV] },
      appEnv,
    );
    const built = await reader.buildLayers(project, selection);
    const diagnostics: Diagnostic[] = [...built.diagnostics];
    const cachePath = path.join(project.dir, CONFIG_CACHE);
    if ((await fs.readFile(cachePath)) !== undefined) {
      diagnostics.push({ severity: 'warning', message: 'bootstrap/cache/config.php exists: Laravel ignores .env until you run php artisan config:clear' });
    }
    const watchPaths = new Set([...built.watchPaths, path.join(project.dir, '.env'), cachePath]);
    if (specific !== undefined) {
      watchPaths.add(path.join(project.dir, specific));
    }
    return { layers: built.layers, diagnostics, watchPaths: [...watchPaths] };
  }
}
