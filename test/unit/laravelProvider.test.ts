import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { mergeLayers } from '../../src/engine/merge';
import { LaravelProvider } from '../../src/laravel/laravelProvider';
import { findLaravelProjects, LARAVEL_KIND, ownsLaravelFileName, UNSET_ENVIRONMENT } from '../../src/laravel/projectDiscovery';
import type { ProjectInfo, Selection } from '../../src/provider';
import { memoryFs } from './support/memoryFs';

/** Project directory of the in-memory fixture. */
const DIR = path.join('/l');

/** The in-memory copy of `test/fixtures/LaravelApp`. */
const FIXTURE: Record<string, string> = {
  '/l/artisan': '#!/usr/bin/env php\n',
  '/l/.env': 'APP_NAME=Shop\nAPP_ENV=local\nAPP_URL=http://localhost\nDB_HOST=127.0.0.1\nDB_URL=mysql://${DB_HOST}/shop\n',
  '/l/.env.testing': 'APP_ENV=testing\nDB_HOST=test-db\n',
  '/l/.env.example': 'APP_NAME=\n',
};

/** The Laravel project of the fixture. */
const PROJECT: ProjectInfo = { id: path.join(DIR, 'artisan'), name: 'l', dir: DIR, projectFile: path.join(DIR, 'artisan'), kind: 'laravel' };

/**
 * Builds a provider over the fixture.
 * @param osEnv OS variables.
 * @param files Files replacing or adding to the fixture.
 * @returns The provider.
 */
const make = (osEnv: Record<string, string> = {}, files: Record<string, string> = {}) =>
  new LaravelProvider({ fs: memoryFs({ ...FIXTURE, ...files }, { listDirs: true }), osEnv });

/**
 * Builds and merges a selection.
 * @param provider The provider.
 * @param selection The simulated shell APP_ENV.
 * @returns The build and the merged values by key.
 */
const build = async (provider: LaravelProvider, selection: Selection) => {
  const result = await provider.buildLayers(PROJECT, selection);
  return { build: result, values: Object.fromEntries(mergeLayers(result.layers, []).map((e) => [e.key, [e.value, e.winner.layerLabel]])) };
};

describe('Laravel discovery', () => {
  /**
   * Validates that a folder holding `artisan` is a project, outside vendor and dependency folders.
   * Expected: one project per `artisan`, of kind `laravel`, sorted by name.
   */
  it('finds one project per artisan file', () => {
    const projects = findLaravelProjects([path.join('/ws/shop/artisan'), path.join('/ws/shop/vendor/x/artisan'), path.join('/ws/admin/artisan')]);
    expect(projects.map((p) => [p.name, p.kind])).toEqual([['admin', LARAVEL_KIND], ['shop', LARAVEL_KIND]]);
    expect(ownsLaravelFileName('artisan')).toBe(true);
    expect(ownsLaravelFileName('.env')).toBe(false);
  });
});

describe('LaravelProvider', () => {
  /**
   * Validates the pickers. Expected: the dropdown is the shell's APP_ENV: `(unset)` then each `.env.X`
   * name except `example`; `(unset)` is preselected without a shell APP_ENV, the shell's value otherwise.
   */
  it('describes the shell APP_ENV choices', async () => {
    const d = await make().describe(PROJECT);
    expect(d.profiles).toEqual([]);
    expect(d.environments).toEqual([UNSET_ENVIRONMENT, 'testing']);
    expect(d.defaultSelection).toEqual({ environment: UNSET_ENVIRONMENT });
    expect(d.mergeLabel).toBe('Simulated — Laravel (.env, or .env.{APP_ENV} instead when it exists; OS variables win)');
    expect((await make({ APP_ENV: 'testing' }).describe(PROJECT)).defaultSelection).toEqual({ environment: 'testing' });
  });

  /**
   * Validates the default load. Expected: only `.env`, with `${DB_HOST}` expanded; APP_ENV in `.env`
   * does not switch files.
   */
  it('loads .env when the shell sets no APP_ENV', async () => {
    const { build: b, values } = await build(make(), { environment: UNSET_ENVIRONMENT });
    expect(b.layers.map((l) => l.label)).toEqual(['.env']);
    expect(values.DB_URL).toEqual(['mysql://127.0.0.1/shop', '.env']);
    expect(values.APP_ENV).toEqual(['local', '.env']);
  });

  /**
   * Validates Laravel's file switch: `.env.{APP_ENV}` is loaded instead of `.env`, not on top of it.
   * Expected: no `.env` layer, so APP_NAME is absent; APP_ENV comes from the simulated shell.
   */
  it('loads .env.{APP_ENV} instead of .env when it exists', async () => {
    const { build: b, values } = await build(make(), { environment: 'testing' });
    expect(b.layers.map((l) => l.label)).toEqual(['.env.testing', 'Shell APP_ENV']);
    expect(values.DB_HOST).toEqual(['test-db', '.env.testing']);
    expect(values.APP_NAME).toBeUndefined();
    expect(values.APP_ENV).toEqual(['testing', 'Shell APP_ENV']);
  });

  /**
   * Validates a shell APP_ENV with no matching file. Expected: `.env` is loaded and the shell's APP_ENV
   * wins over the file's.
   */
  it('falls back to .env when .env.{APP_ENV} does not exist', async () => {
    const { build: b, values } = await build(make(), { environment: 'staging' });
    expect(b.layers.map((l) => l.label)).toEqual(['.env', 'Shell APP_ENV']);
    expect(values.APP_ENV).toEqual(['staging', 'Shell APP_ENV']);
  });

  /**
   * Validates OS precedence (phpdotenv's immutable repository). Expected: an OS variable the file also
   * sets wins.
   */
  it('lets OS variables win', async () => {
    const { values } = await build(make({ DB_HOST: 'os-db' }), { environment: UNSET_ENVIRONMENT });
    expect(values.DB_HOST).toEqual(['os-db', 'Environment (OS)']);
  });

  /**
   * Validates the config cache warning. Expected: a warning when `bootstrap/cache/config.php` exists,
   * and the file watched either way.
   */
  it('warns when the configuration is cached', async () => {
    const { build: b } = await build(make({}, { '/l/bootstrap/cache/config.php': '<?php return [];' }), { environment: UNSET_ENVIRONMENT });
    expect(b.diagnostics).toContainEqual({ severity: 'warning', message: 'bootstrap/cache/config.php exists: Laravel ignores .env until you run php artisan config:clear' });
    expect(b.watchPaths).toContain(path.join(DIR, 'bootstrap', 'cache', 'config.php'));
  });
});
