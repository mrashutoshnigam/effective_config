import { globToRegExp } from './engine/mask';
import type { ProjectDescription, ProjectInfo } from './provider';

/** Normalizes a path to forward slashes without a trailing separator. */
function norm(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}

/**
 * Resolves the folders to skip during discovery.
 * @param configured Value of `effectiveConfig.discovery.ignoredFolders`; empty means unset.
 * @param defaults The ecosystem's own default list.
 * @returns The configured folders (trimmed, blanks dropped) when any remain, else the defaults.
 */
export function resolveIgnored(configured: readonly string[], defaults: readonly string[]): readonly string[] {
  const cleaned = configured.map((f) => f.trim()).filter((f) => f.length > 0);
  return cleaned.length > 0 ? cleaned : defaults;
}

/**
 * Tells whether any segment of a path is an ignored folder.
 * @param dir Directory path with `/` or `\\` separators (workspace-relative or absolute).
 * @param ignored Ignored folder names, compared case-insensitively.
 * @returns True when a segment names an ignored folder.
 */
export function hasIgnoredSegment(dir: string, ignored: readonly string[]): boolean {
  const names = new Set(ignored.map((f) => f.toLowerCase()));
  return dir.split(/[\\/]/).some((segment) => names.has(segment.toLowerCase()));
}

/**
 * Returns a directory relative to the deepest workspace folder containing it.
 * @param dir Absolute directory.
 * @param roots Absolute workspace folder paths.
 * @returns The relative path with `/` separators, `.` for the root itself, or the full path without a leading `/` when no root contains it.
 */
function relativeToRoot(dir: string, roots: readonly string[]): string {
  const nd = norm(dir);
  const lower = nd.toLowerCase();
  const root = roots
    .map(norm)
    .filter((r) => lower === r.toLowerCase() || lower.startsWith(r.toLowerCase() + '/'))
    .sort((a, b) => b.length - a.length)[0];
  return root === undefined ? nd.replace(/^\/+/, '') : nd.slice(root.length).replace(/^\/+/, '') || '.';
}

/**
 * Tells whether a project directory lies inside an ignored folder, looking only below its workspace
 * folder, so an ancestor of the workspace named like an ignored folder does not hide every project.
 * @param dir Absolute project directory.
 * @param roots Absolute workspace folder paths; with none, every segment of the path counts.
 * @param ignored Ignored folder names, compared case-insensitively.
 * @returns True when a segment below the workspace folder names an ignored folder.
 */
export function isIgnoredBelowRoot(dir: string, roots: readonly string[], ignored: readonly string[]): boolean {
  return hasIgnoredSegment(roots.length === 0 ? dir : relativeToRoot(dir, roots), ignored);
}

/**
 * Builds the `findFiles` exclude glob for a list of ignored folders.
 * @param folders Folder names to skip at any depth.
 * @returns A brace glob, or undefined for an empty list (an empty `{}` glob is invalid).
 */
export function excludeGlob(folders: readonly string[]): string | undefined {
  return folders.length > 0 ? `**/{${folders.join(',')}}/**` : undefined;
}

/**
 * Tells whether a project directory passes the `discovery.include` allowlist.
 * @param dir Absolute project directory.
 * @param roots Absolute workspace folder paths.
 * @param include Globs (case-insensitive, `*` matches any characters including `/`) over the
 * workspace-relative directory; the workspace root itself is `.`. A glob naming a folder also covers
 * the projects below it. Empty means no restriction.
 * @returns True when the project is allowed.
 */
export function isIncluded(dir: string, roots: readonly string[], include: readonly string[]): boolean {
  if (include.length === 0) {
    return true;
  }
  const rel = relativeToRoot(dir, roots);
  const segments = rel === '.' ? ['.'] : rel.split('/');
  // The workspace root is an ancestor of every project, so `.` admits nested projects too.
  const prefixes = ['.', ...(rel === '.' ? [] : segments.map((_, i) => segments.slice(0, i + 1).join('/')))];
  const matchers = include.map((g) => globToRegExp(norm(g.trim()) || '.'));
  return prefixes.some((prefix) => matchers.some((m) => m.test(prefix)));
}

/**
 * Applies the configured default environment to a project description.
 * @param description What the provider reported for the project.
 * @param project The project.
 * @param globalDefault `effectiveConfig.defaultEnvironment`; empty means unset.
 * @param perProject `effectiveConfig.defaultEnvironmentByProject`, keyed by project name.
 * @returns The same description when nothing applies (no entry, or the project does not offer that
 * environment); otherwise a copy whose default selection uses the configured environment and keeps
 * the provider's default profile.
 */
export function applyDefaultEnvironment(
  description: ProjectDescription,
  project: ProjectInfo,
  globalDefault: string,
  perProject: Readonly<Record<string, string>>,
): ProjectDescription {
  const own = Object.hasOwn(perProject, project.name) ? perProject[project.name] : undefined;
  const wanted = own || globalDefault;
  if (!wanted || !description.environments.includes(wanted)) {
    return description;
  }
  return { ...description, defaultSelection: { ...description.defaultSelection, environment: wanted } };
}
