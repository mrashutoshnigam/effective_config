import * as path from 'node:path';
import type { ProjectInfo } from '../provider';
import { hasIgnoredSegment } from '../discovery';

/** Kind of a Laravel project. */
export const LARAVEL_KIND = 'laravel';

/** File marking a Laravel application root. */
export const ARTISAN_FILE = 'artisan';

/** Environment choice meaning the shell sets no `APP_ENV`, so Laravel loads `.env`. */
export const UNSET_ENVIRONMENT = '(unset)';

/** Folder names under which `artisan` files are not projects (compared case-insensitively). */
export const IGNORED_FOLDERS: readonly string[] = ['vendor', 'node_modules', '.git'];

/** Workspace glob matching every `artisan` file. */
export const LARAVEL_MARKER_GLOB = `**/${ARTISAN_FILE}`;

/** Workspace glob excluding {@link IGNORED_FOLDERS}. */
export const LARAVEL_EXCLUDE_GLOB = `**/{${IGNORED_FOLDERS.join(',')}}/**`;

/**
 * Tells whether a path lies inside an ignored folder.
 * @param dir Directory to check.
 * @param ignored Ignored folder names.
 * @returns True when one of its segments is in the ignored list.
 */
function isIgnored(dir: string, ignored: readonly string[]): boolean {
  return hasIgnoredSegment(dir, ignored);
}

/**
 * Finds Laravel projects: one per folder holding `artisan`, outside {@link IGNORED_FOLDERS}.
 * @param markerPaths Absolute paths of the `artisan` files found in the workspace.
 * @param ignored Folder names to skip; defaults to the ecosystem's own list.
 * @returns Projects of {@link LARAVEL_KIND}, identified by their `artisan` file, sorted by name.
 */
export function findLaravelProjects(markerPaths: string[], ignored: readonly string[] = IGNORED_FOLDERS): ProjectInfo[] {
  return markerPaths
    .filter((marker) => path.basename(marker) === ARTISAN_FILE && !isIgnored(path.dirname(marker), ignored))
    .map((projectFile): ProjectInfo => {
      const dir = path.dirname(projectFile);
      return { id: projectFile, name: path.basename(dir), dir, projectFile, kind: LARAVEL_KIND };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Tells whether a file belongs to a Laravel project.
 * @param fileName File name without directory.
 * @returns True for `artisan`.
 */
export function ownsLaravelFileName(fileName: string): boolean {
  return fileName === ARTISAN_FILE;
}
