import * as path from 'node:path';
import type { ProjectInfo } from '../provider';
import type { FileSystem } from '../sources/fileSystem';
import { isIgnoredBelowRoot } from '../discovery';

/** Kind of a Go project using Viper. */
export const GO_KIND = 'go';

/** Environment choice meaning no overlay file is merged. */
export const NO_OVERLAY = '(none)';

/** Folder names under which modules are not projects (compared case-insensitively). */
export const IGNORED_FOLDERS: readonly string[] = ['vendor', 'node_modules', '.git'];

/** Workspace glob matching every Go module file. */
export const GO_MARKER_GLOB = '**/go.mod';

/** Workspace glob excluding {@link IGNORED_FOLDERS}. */
export const GO_EXCLUDE_GLOB = `**/{${IGNORED_FOLDERS.join(',')}}/**`;

/** A requirement of Viper in `go.mod`. */
const VIPER_MODULE = /\bgithub\.com\/spf13\/viper\b/;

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
 * Finds Go modules that use Viper: one project per `go.mod` requiring `github.com/spf13/viper`.
 * @param markerPaths Absolute paths of the `go.mod` files found in the workspace.
 * @param fs File system to read them with.
 * @param ignored Folder names to skip; defaults to the ecosystem's own list.
 * @param roots Absolute workspace folders; ignored names are matched only below them.
 * @returns Projects of {@link GO_KIND}, identified by their `go.mod`, sorted by name.
 */
export async function findViperProjects(markerPaths: string[], fs: FileSystem, ignored: readonly string[] = IGNORED_FOLDERS, roots: readonly string[] = []): Promise<ProjectInfo[]> {
  const candidates = markerPaths.filter((p) => path.basename(p) === 'go.mod' && !isIgnored(path.dirname(p), ignored, roots));
  const texts = await Promise.all(candidates.map((p) => fs.readFile(p)));
  return candidates
    .filter((_, i) => VIPER_MODULE.test(texts[i] ?? ''))
    .map((projectFile): ProjectInfo => {
      const dir = path.dirname(projectFile);
      return { id: projectFile, name: path.basename(dir), dir, projectFile, kind: GO_KIND };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Tells whether a file belongs to a Go project.
 * @param fileName File name without directory.
 * @returns True for `go.mod`.
 */
export function ownsGoFileName(fileName: string): boolean {
  return fileName === 'go.mod';
}
