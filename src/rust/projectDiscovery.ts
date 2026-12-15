import * as path from 'node:path';
import type { ProjectInfo } from '../provider';
import type { FileSystem } from '../sources/fileSystem';
import { isIgnoredBelowRoot } from '../discovery';

/** Kind of a Rust crate using config-rs. */
export const RUST_KIND = 'rust';

/** Folder names under which crates are not projects (compared case-insensitively). */
export const IGNORED_FOLDERS: readonly string[] = ['target', 'node_modules', '.git'];

/** Workspace glob matching every crate manifest. */
export const RUST_MARKER_GLOB = '**/Cargo.toml';

/** Workspace glob excluding {@link IGNORED_FOLDERS}. */
export const RUST_EXCLUDE_GLOB = `**/{${IGNORED_FOLDERS.join(',')}}/**`;

/** A `config = ...` dependency line, or a `[dependencies.config]` table, in `Cargo.toml`. */
const CONFIG_DEPENDENCY = /^\s*(config\s*=|\[(?:[\w-]+\.)?dependencies\.config\])/m;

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
 * Finds crates that use config-rs: one project per `Cargo.toml` with a `config` dependency.
 * @param markerPaths Absolute paths of the `Cargo.toml` files found in the workspace.
 * @param fs File system to read them with.
 * @param ignored Folder names to skip; defaults to the ecosystem's own list.
 * @param roots Absolute workspace folders; ignored names are matched only below them.
 * @returns Projects of {@link RUST_KIND}, identified by their `Cargo.toml`, sorted by name.
 */
export async function findConfigRsProjects(markerPaths: string[], fs: FileSystem, ignored: readonly string[] = IGNORED_FOLDERS, roots: readonly string[] = []): Promise<ProjectInfo[]> {
  const candidates = markerPaths.filter((p) => path.basename(p) === 'Cargo.toml' && !isIgnored(path.dirname(p), ignored, roots));
  const texts = await Promise.all(candidates.map((p) => fs.readFile(p)));
  return candidates
    .filter((_, i) => CONFIG_DEPENDENCY.test(texts[i] ?? ''))
    .map((projectFile): ProjectInfo => {
      const dir = path.dirname(projectFile);
      return { id: projectFile, name: path.basename(dir), dir, projectFile, kind: RUST_KIND };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Tells whether a file belongs to a Rust project.
 * @param fileName File name without directory.
 * @returns True for `Cargo.toml`.
 */
export function ownsRustFileName(fileName: string): boolean {
  return fileName === 'Cargo.toml';
}
