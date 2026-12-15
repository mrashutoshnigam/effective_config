import * as path from 'node:path';
import type { ProjectInfo } from '../provider';
import { OVERRIDE_COMPOSE_FILES, PRIMARY_COMPOSE_FILES } from './composeFiles';
import { isIgnoredBelowRoot } from '../discovery';

/** Kind of a Compose project. */
export const COMPOSE_KIND = 'compose';

/** Folder names under which compose files are not projects (compared case-insensitively). */
export const IGNORED_FOLDERS: string[] = ['node_modules', '.git'];

/** Workspace glob matching every primary compose file, built from {@link PRIMARY_COMPOSE_FILES}. */
export const COMPOSE_MARKER_GLOB = `**/{${PRIMARY_COMPOSE_FILES.join(',')}}`;

/** Workspace glob excluding {@link IGNORED_FOLDERS}. */
export const COMPOSE_EXCLUDE_GLOB = `**/{${IGNORED_FOLDERS.join(',')}}/**`;

/**
 * Ranks a file name among the primary compose files.
 * @param fileName File name without directory.
 * @returns Its index in {@link PRIMARY_COMPOSE_FILES}, or -1 when it is not a primary file.
 */
function primaryRank(fileName: string): number {
  return PRIMARY_COMPOSE_FILES.indexOf(fileName.toLowerCase());
}

/**
 * Tells whether a path lies inside an ignored folder.
 * @param dir Directory to check.
 * @param ignored Ignored folder names.
 * @param roots Workspace folders; only segments below them count (the whole path when empty).
 * @returns True when one of its segments is in the ignored list.
 */
function isIgnored(dir: string, ignored: readonly string[], roots: readonly string[]): boolean {
  return isIgnoredBelowRoot(dir, roots, ignored);
}

/**
 * Finds Compose projects: one per directory holding a primary compose file, outside {@link IGNORED_FOLDERS}.
 * @param markerPaths Absolute paths of the primary compose files found in the workspace.
 * @param ignored Folder names to skip; defaults to the ecosystem's own list.
 * @param roots Absolute workspace folders; ignored names are matched only below them.
 * @returns Projects of {@link COMPOSE_KIND}, identified by the directory's first primary file in
 * Compose's lookup order and named after the directory, sorted by name.
 */
export function findComposeProjects(markerPaths: string[], ignored: readonly string[] = IGNORED_FOLDERS, roots: readonly string[] = []): ProjectInfo[] {
  const byDir = new Map<string, string>();
  for (const marker of markerPaths) {
    const dir = path.dirname(marker);
    const rank = primaryRank(path.basename(marker));
    if (rank < 0 || isIgnored(dir, ignored, roots)) {
      continue;
    }
    const current = byDir.get(dir);
    if (current === undefined || rank < primaryRank(path.basename(current))) {
      byDir.set(dir, marker);
    }
  }
  return [...byDir.entries()]
    .map(([dir, projectFile]): ProjectInfo => ({ id: projectFile, name: path.basename(dir), dir, projectFile, kind: COMPOSE_KIND }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Tells whether a file belongs to a Compose project.
 * @param fileName File name without directory.
 * @returns True for primary and override compose file names, in any case.
 */
export function ownsComposeFileName(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return PRIMARY_COMPOSE_FILES.includes(lower) || OVERRIDE_COMPOSE_FILES.includes(lower);
}
