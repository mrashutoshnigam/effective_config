import * as path from 'node:path';
import type { ProjectInfo } from '../provider';
import type { FileSystem } from '../sources/fileSystem';
import { WORKLOAD_POD_SPECS } from './manifests';
import { isIgnoredBelowRoot } from '../discovery';

/** Kind of a Kubernetes manifest project. */
export const KUBERNETES_KIND = 'kubernetes';

/** Folder names under which manifests are not projects (compared case-insensitively). */
export const IGNORED_FOLDERS: readonly string[] = ['node_modules', '.git'];

/** Workspace glob matching every YAML file, the candidates for manifests. */
export const KUBERNETES_CANDIDATE_GLOB = '**/*.{yaml,yml}';

/** Workspace glob excluding {@link IGNORED_FOLDERS}. */
export const KUBERNETES_EXCLUDE_GLOB = `**/{${IGNORED_FOLDERS.join(',')}}/**`;

/** Most YAML files discovery reads, so a huge workspace cannot stall project discovery. */
export const MAX_CANDIDATE_FILES = 2000;

/** Largest manifest read, in characters (1 MiB); larger YAML is data, not a manifest someone edits. */
export const MAX_MANIFEST_CHARS = 1024 * 1024;

/** A top-level `kind:` line naming a workload, in any document of the file. */
const WORKLOAD_KIND_LINE = new RegExp(`^kind:[ \\t]*["']?(${Object.keys(WORKLOAD_POD_SPECS).join('|')})["']?[ \\t]*(#.*)?$`, 'm');

/**
 * Tells whether a file is a static workload manifest: not a template, with a top-level workload `kind`.
 * A cheap text check, so discovery does not parse every YAML file of the workspace.
 * @param text File contents.
 * @returns True when the file holds a workload and no template syntax.
 */
export function isWorkloadManifest(text: string): boolean {
  return !isTemplated(text) && WORKLOAD_KIND_LINE.test(text);
}

/**
 * Tells whether a file holds Go template syntax, as Helm chart templates do; such files are not static
 * manifests and are not read.
 * @param text File contents.
 * @returns True when the text contains `{{`.
 */
export function isTemplated(text: string): boolean {
  return text.includes('{{');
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
 * Finds Kubernetes projects: one per folder holding a static workload manifest.
 * @param candidatePaths Absolute paths of YAML files found in the workspace.
 * @param fs File system to read them with.
 * @param ignored Folder names to skip; defaults to the ecosystem's own list.
 * @param roots Absolute workspace folders; ignored names are matched only below them.
 * @returns Projects of {@link KUBERNETES_KIND}, identified by the folder's first workload manifest by
 * name and named after the folder, sorted by name. Files above {@link MAX_MANIFEST_CHARS} are skipped.
 */
export async function findKubernetesProjects(candidatePaths: string[], fs: FileSystem, ignored: readonly string[] = IGNORED_FOLDERS, roots: readonly string[] = []): Promise<ProjectInfo[]> {
  const candidates = candidatePaths.filter((p) => !isIgnored(path.dirname(p), ignored, roots));
  const texts = await Promise.all(candidates.map((p) => fs.readFile(p)));
  const byDir = new Map<string, string>();
  candidates.forEach((file, i) => {
    const text = texts[i];
    if (text === undefined || text.length > MAX_MANIFEST_CHARS || !isWorkloadManifest(text)) {
      return;
    }
    const dir = path.dirname(file);
    const current = byDir.get(dir);
    if (current === undefined || path.basename(file).localeCompare(path.basename(current)) < 0) {
      byDir.set(dir, file);
    }
  });
  return [...byDir.entries()]
    .map(([dir, projectFile]): ProjectInfo => ({ id: projectFile, name: path.basename(dir), dir, projectFile, kind: KUBERNETES_KIND }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
