import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { mergeLayers } from '../../src/engine/merge';
import { RailsProvider } from '../../src/rails/railsProvider';
import { findRailsProjects, ownsRailsFileName, RAILS_KIND } from '../../src/rails/projectDiscovery';
import type { ProjectInfo, Selection } from '../../src/provider';
import { memoryFs } from './support/memoryFs';

/** Project directory of the in-memory fixture. */
const DIR = path.join('/r');

/** The in-memory copy of `test/fixtures/RailsApp`. */
const FIXTURE: Record<string, string> = {
  '/r/config/application.rb': 'module Shop\n  class Application < Rails::Application\n  end\nend\n',
  '/r/Gemfile': "source 'https://rubygems.org'\ngem 'rails'\ngem 'dotenv-rails', groups: [:development, :test]\n",
  '/r/.env': 'LEVEL=base\nONLY_BASE=1\nRAILS_ENV=production\n',
  '/r/.env.development': 'LEVEL=development\n',
  '/r/.env.local': 'LEVEL=local\n',
  '/r/.env.development.local': 'LEVEL=development-local\n',
  '/r/.env.test': 'LEVEL=test\n',
};

/** The Rails project of the fixture. */
const PROJECT: ProjectInfo = { id: path.join(DIR, 'config', 'application.rb'), name: 'r', dir: DIR, projectFile: path.join(DIR, 'config', 'application.rb'), kind: 'rails' };

/**
 * Builds a provider over the fixture.
 * @param osEnv OS variables.
 * @param files Files replacing or adding to the fixture.
 * @returns The provider.
 */
const make = (osEnv: Record<string, string> = {}, files: Record<string, string> = {}) => new RailsProvider({ fs: memoryFs({ ...FIXTURE, ...files }), osEnv });

/**
 * Builds and merges a selection.
 * @param provider The provider.
 * @param selection The Rails environment.
 * @returns The build and the merged entries by key.
 */
const build = async (provider: RailsProvider, selection: Selection) => {
  const result = await provider.buildLayers(PROJECT, selection);
  return { build: result, byKey: new Map(mergeLayers(result.layers, []).map((e) => [e.key, e])) };
};

describe('Rails discovery', () => {
  /**
   * Validates that a folder with `config/application.rb` is a project. Expected: the project folder is
   * the parent of `config`, identified by `config/application.rb`; vendored copies are skipped.
   */
  it('finds one project per config/application.rb', () => {
    const projects = findRailsProjects([path.join('/ws/shop/config/application.rb'), path.join('/ws/shop/vendor/bundle/x/config/application.rb')]);
    expect(projects.map((p) => [p.name, p.kind, p.dir, p.projectFile])).toEqual([['shop', RAILS_KIND, path.join('/ws/shop'), path.join('/ws/shop/config/application.rb')]]);
    expect(ownsRailsFileName('Gemfile')).toBe(true);
  });
});

describe('RailsProvider', () => {
  /**
   * Validates the pickers. Expected: development, staging, production and test offered; the default from
   * the OS RAILS_ENV, then RACK_ENV, else development; `.env`'s RAILS_ENV is ignored, since Rails reads
   * it before dotenv loads.
   */
  it('describes environments from the OS only', async () => {
    const d = await make().describe(PROJECT);
    expect(d.environments).toEqual(['development', 'staging', 'production', 'test']);
    expect(d.defaultSelection).toEqual({ environment: 'development' });
    expect(d.mergeLabel).toBe('Simulated — dotenv-rails (.env < .env.{env} < .env.local < .env.{env}.local; OS variables win)');
    expect((await make({ RACK_ENV: 'staging' }).describe(PROJECT)).defaultSelection.environment).toBe('staging');
    expect((await make({ RAILS_ENV: 'test', RACK_ENV: 'staging' }).describe(PROJECT)).defaultSelection.environment).toBe('test');
  });

  /**
   * Validates dotenv-rails precedence. Expected: `.env.development.local` wins, with `.env.local`,
   * `.env.development` and `.env` in its chain; ONLY_BASE from `.env`.
   */
  it('layers .env < .env.{env} < .env.local < .env.{env}.local', async () => {
    const { byKey } = await build(make(), { environment: 'development' });
    const level = byKey.get('LEVEL')!;
    expect(level.value).toBe('development-local');
    expect(level.overridden.map((c) => c.layerLabel)).toEqual(['.env', '.env.development', '.env.local']);
    expect(byKey.get('ONLY_BASE')?.value).toBe('1');
  });

  /**
   * Validates the test environment, where dotenv-rails skips `.env.local` so tests are repeatable.
   * Expected: `.env.test` wins and `.env.local` is not a layer.
   */
  it('skips .env.local in test', async () => {
    const { build: b, byKey } = await build(make(), { environment: 'test' });
    expect(b.layers.map((l) => l.label)).not.toContain('.env.local');
    expect(byKey.get('LEVEL')?.value).toBe('test');
  });

  /**
   * Validates OS precedence. Expected: an OS value wins over every file.
   */
  it('lets OS variables win', async () => {
    const { byKey } = await build(make({ LEVEL: 'os' }), { environment: 'development' });
    expect(byKey.get('LEVEL')?.winner.layerLabel).toBe('Environment (OS)');
  });

  /**
   * Validates the gem check. Expected: no note when the Gemfile names dotenv-rails or dotenv; an info
   * when it names neither or is missing, since Rails then loads no `.env` file.
   */
  it('notes when the Gemfile does not load dotenv', async () => {
    expect((await build(make(), { environment: 'development' })).build.diagnostics).toEqual([]);
    expect((await build(make({}, { '/r/Gemfile': "gem 'dotenv'\n" }), { environment: 'development' })).build.diagnostics).toEqual([]);
    const without = await build(make({}, { '/r/Gemfile': "gem 'rails'\n" }), { environment: 'development' });
    expect(without.build.diagnostics).toEqual([{ severity: 'info', message: 'the Gemfile names neither dotenv nor dotenv-rails, so Rails loads no .env file; only OS variables they name are shown' }]);
  });

  /**
   * Validates that without the gem the `.env` files are not shown as effective, since Rails never reads
   * them, while OS variables they name still are. Expected: no dotenv layer, LEVEL from the OS, and
   * ONLY_BASE (set only in `.env`) absent; with no Gemfile at all, the same.
   */
  it('shows only OS variables when the Gemfile does not load dotenv', async () => {
    for (const files of [{ '/r/Gemfile': "gem 'rails'\n" }, { '/r/Gemfile': undefined as unknown as string }]) {
      const fs = Object.fromEntries(Object.entries({ ...FIXTURE, ...files }).filter(([, text]) => text !== undefined));
      const provider = new RailsProvider({ fs: memoryFs(fs), osEnv: { LEVEL: 'os' } });
      const { build: b, byKey } = await build(provider, { environment: 'development' });
      expect(b.layers.map((l) => l.kind)).toEqual(['envOs']);
      expect(byKey.get('LEVEL')?.value).toBe('os');
      expect(byKey.has('ONLY_BASE')).toBe(false);
    }
  });
});
