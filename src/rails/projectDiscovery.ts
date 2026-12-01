import * as path from 'node:path';
import type { ProjectInfo } from '../provider';

/** Kind of a Rails project. */
export const RAILS_KIND = 'rails';

/** File marking a Rails application, relative to its root. */
export const APPLICATION_FILE = path.join('config', 'application.rb');

/** Folder names under which applications are not projects (compared case-insensitively). */
export const IGNORED_FOLDERS: readonly string[] = ['vendor', 'node_modules', '.git'];

/** Workspace glob matching every Rails application file. */
export const RAILS_MARKER_GLOB = '**/config/application.rb';

/** Workspace glob excluding {@link IGNORED_FOLDERS}. */
export const RAILS_EXCLUDE_GLOB = `**/{${IGNORED_FOLDERS.join(',')}}/**`;

/**
 * Tells whether a path lies inside an ignored folder.
 * @param dir Directory to check.
 * @returns True when one of its segments is in {@link IGNORED_FOLDERS}.
 */
function isIgnored(dir: string): boolean {
  return dir.split(/[\\/]/).some((segment) => IGNORED_FOLDERS.includes(segment.toLowerCase()));
}

/**
 * Finds Rails projects: one per folder holding `config/application.rb`, outside {@link IGNORED_FOLDERS}.
 * @param markerPaths Absolute paths of the `config/application.rb` files found in the workspace.
 * @returns Projects of {@link RAILS_KIND} rooted at the parent of `config`, identified by the marker, sorted by name.
 */
export function findRailsProjects(markerPaths: string[]): ProjectInfo[] {
  return markerPaths
    .filter((marker) => path.basename(marker) === 'application.rb' && path.basename(path.dirname(marker)) === 'config')
    .map((projectFile): ProjectInfo => {
      const dir = path.dirname(path.dirname(projectFile));
      return { id: projectFile, name: path.basename(dir), dir, projectFile, kind: RAILS_KIND };
    })
    .filter((p) => !isIgnored(p.dir))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Tells whether a file belongs to a Rails project.
 * @param fileName File name without directory.
 * @returns True for `Gemfile`.
 */
export function ownsRailsFileName(fileName: string): boolean {
  return fileName === 'Gemfile';
}
