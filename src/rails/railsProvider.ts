import * as path from 'node:path';
import type { ConfigTemplate } from '../engine/gaps';
import type { ConfigProvider, LayerBuild, ProjectDescription, ProjectInfo, Selection } from '../provider';
import { DOTENV_WATCH_GLOBS, listDotenvEnvironments } from '../sources/dotenvEnvironments';
import { DotenvProviderBase } from '../sources/dotenvProviderBase';
import { readEnvExample } from '../sources/envExample';
import type { FileSystem } from '../sources/fileSystem';
import type { OsEnvPolicy } from '../sources/osEnvPolicy';

/** Construction options of {@link RailsProvider}. */
export interface RailsProviderOptions {
  /** File system used for all reads. */
  fs: FileSystem;
  /** OS environment variables (undefined values already dropped). */
  osEnv: Record<string, string>;
  /** Which OS variables the OS layer shows; defaults to each language's own relevance filter. */
  osEnvPolicy?: OsEnvPolicy;
}

/** Merge label shown in the panel. */
const MERGE_LABEL = 'Simulated — dotenv-rails (.env < .env.{env} < .env.local < .env.{env}.local; OS variables win)';

/** Variables naming the Rails environment, in the order Rails reads them. */
const ENVIRONMENT_VARIABLES: readonly string[] = ['RAILS_ENV', 'RACK_ENV'];

/** Environment Rails runs in when the shell names none. */
const DEFAULT_ENVIRONMENT = 'development';

/** The environment in which dotenv-rails skips `.env.local`, so test runs do not depend on a machine. */
const TEST_ENVIRONMENT = 'test';

/** A `gem 'dotenv'` or `gem 'dotenv-rails'` line in a Gemfile. */
const DOTENV_GEM = /^\s*gem\s+['"]dotenv(-rails)?['"]/m;

/** Reads the env files of one environment with the shared dotenv machinery. */
class RailsFileReader extends DotenvProviderBase {
  /** Not used: {@link RailsProvider} describes the project. */
  async describe(): Promise<ProjectDescription> {
    throw new Error('RailsFileReader only builds layers');
  }
}

/**
 * Simulates dotenv-rails (`Dotenv::Rails#files`): `.env.{env}.local`, `.env.local` (not under `test`),
 * `.env.{env}` and `.env`, the first file setting a variable winning and the OS winning over all of them,
 * because `Dotenv.load` never overrides. The environment comes from the OS only, as Rails reads it before
 * dotenv runs.
 */
export class RailsProvider implements ConfigProvider {
  /**
   * Creates the provider.
   * @param options Environment access.
   */
  constructor(private readonly options: RailsProviderOptions) {}

  /** @inheritdoc */
  async describe(project: ProjectInfo): Promise<ProjectDescription> {
    const environments = listDotenvEnvironments(await this.options.fs.listDir(project.dir));
    if (!environments.some((e) => e.toLowerCase() === TEST_ENVIRONMENT)) {
      environments.push(TEST_ENVIRONMENT);
    }
    const fromShell = ENVIRONMENT_VARIABLES.map((name) => this.options.osEnv[name]?.trim()).find((v) => v);
    return {
      profiles: [],
      environments,
      profileEnvironments: {},
      defaultSelection: { environment: fromShell ?? DEFAULT_ENVIRONMENT },
      mergeLabel: MERGE_LABEL,
      envVarSeparator: '__',
      watchGlobs: [...DOTENV_WATCH_GLOBS, 'Gemfile'],
    };
  }

  /** @inheritdoc */
  readTemplate(project: ProjectInfo): Promise<ConfigTemplate | undefined> {
    return readEnvExample(this.options, project.dir);
  }

  /** @inheritdoc */
  async buildLayers(project: ProjectInfo, selection: Selection): Promise<LayerBuild> {
    const { fs, osEnv, osEnvPolicy } = this.options;
    const isTest = selection.environment === TEST_ENVIRONMENT;
    const envFiles = ['.env', '.env.{env}', ...(isTest ? [] : ['.env.local']), '.env.{env}.local'];
    const reader = new RailsFileReader({
      fs, osEnv, osEnvPolicy, envFiles, fileOverridesOs: false, envPrefixes: [], nestedDelimiter: '', environmentVariables: [...ENVIRONMENT_VARIABLES],
    });
    const built = await reader.buildLayers(project, selection);
    const gemfilePath = path.join(project.dir, 'Gemfile');
    const gemfile = await fs.readFile(gemfilePath);
    const diagnostics = [...built.diagnostics];
    let layers = built.layers;
    if (gemfile === undefined || !DOTENV_GEM.test(gemfile)) {
      // Rails never reads the files then, so they must not look effective; the OS variables are still
      // what the app sees.
      layers = layers.filter((l) => l.kind !== 'dotenv');
      diagnostics.push({ severity: 'info', message: 'the Gemfile names neither dotenv nor dotenv-rails, so Rails loads no .env file; only OS variables apply' });
    }
    return { layers, diagnostics, watchPaths: [...built.watchPaths, gemfilePath] };
  }
}
