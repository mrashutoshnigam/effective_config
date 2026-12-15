import type { FileSystem } from '../sources/fileSystem';
import type { ProjectInfo } from '../provider';
import { hasIgnoredSegment } from '../discovery';

/** Kind of a Python project. */
export const PYTHON_KIND = 'python';

/** Files whose presence marks a directory as a Python project, in id-preference order. */
export const PYTHON_MARKERS: string[] = ['pyproject.toml', 'requirements.txt', 'setup.py', 'setup.cfg', 'Pipfile'];

/** Directory names under which marker files are ignored (compared case-insensitively). */
export const IGNORED_FOLDERS: string[] = ['node_modules', '.venv', 'venv', 'env', '__pycache__', 'site-packages', '.git', 'bin', 'obj'];

/** Normalizes a path for comparison: forward slashes, lower case, no trailing slash. */
function norm(p: string): string {
  const s = p.replace(/\\/g, '/').toLowerCase();
  return s.length > 1 && s.endsWith('/') ? s.slice(0, -1) : s;
}

/** Splits a path at its last separator (either kind). */
function splitPath(p: string): { dir: string; base: string } {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i < 0 ? { dir: '', base: p } : { dir: p.slice(0, i), base: p.slice(i + 1) };
}

/** Last path segment, ignoring trailing separators. */
function basename(p: string): string {
  return splitPath(p.replace(/[\\/]+$/, '')).base;
}

/** Joins a directory and a name using the directory's separator style. */
function join(dir: string, name: string): string {
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  return dir.endsWith('/') || dir.endsWith('\\') ? dir + name : dir + sep + name;
}

/** Tells whether a directory listing contains `.env` or `.env.*` (case-insensitive). */
function hasEnvFile(names: string[]): boolean {
  return names.some((n) => {
    const l = n.toLowerCase();
    return l === '.env' || l.startsWith('.env.');
  });
}

/**
 * Finds Python projects: directories holding a marker file and a `.env`/`.env.*` file, plus a
 * fallback project for each workspace root that has none at or under it but has a `.env` itself.
 * @param markerPaths Absolute paths of marker files found in the workspace.
 * @param workspaceRoots Absolute workspace folder paths.
 * @param fs File system used to list directories.
 * @param ignored Folder names to skip; defaults to {@link IGNORED_FOLDERS}.
 * @returns Projects of {@link PYTHON_KIND} sorted by name, then directory. A project's `id` and
 * `projectFile` are its first marker in {@link PYTHON_MARKERS} order (the `.env` path for fallback projects).
 */
export async function findPythonProjects(
  markerPaths: string[],
  workspaceRoots: string[],
  fs: FileSystem,
  ignored: readonly string[] = IGNORED_FOLDERS,
): Promise<ProjectInfo[]> {
  const byDir = new Map<string, { dir: string; markers: Map<string, string> }>();
  for (const markerPath of markerPaths) {
    const { dir, base } = splitPath(markerPath);
    const nd = norm(dir);
    const roots = workspaceRoots.map(norm).filter((r) => nd === r || nd.startsWith(r + '/'));
    const root = roots.sort((a, b) => b.length - a.length)[0];
    const below = root === undefined ? nd : nd.slice(root.length);
    if (hasIgnoredSegment(below, ignored)) {
      continue;
    }
    const markerIndex = PYTHON_MARKERS.findIndex((m) => m.toLowerCase() === base.toLowerCase());
    if (markerIndex < 0) {
      continue;
    }
    const key = norm(dir);
    const entry = byDir.get(key) ?? { dir, markers: new Map<string, string>() };
    entry.markers.set(PYTHON_MARKERS[markerIndex], markerPath);
    byDir.set(key, entry);
  }

  const projects: ProjectInfo[] = [];
  for (const { dir, markers } of byDir.values()) {
    if (!hasEnvFile(await fs.listDir(dir))) {
      continue;
    }
    const first = PYTHON_MARKERS.find((m) => markers.has(m));
    const file = first === undefined ? undefined : markers.get(first);
    if (file !== undefined) {
      projects.push({ id: file, name: basename(dir), dir, projectFile: file, kind: PYTHON_KIND });
    }
  }

  const markerProjects = [...projects];
  for (const root of workspaceRoots) {
    const r = norm(root);
    if (markerProjects.some((p) => norm(p.dir) === r || norm(p.dir).startsWith(r + '/'))) {
      continue;
    }
    const envName = (await fs.listDir(root)).find((n) => n.toLowerCase() === '.env');
    if (envName !== undefined) {
      const file = join(root, envName);
      projects.push({ id: file, name: basename(root), dir: root, projectFile: file, kind: PYTHON_KIND });
    }
  }

  const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return projects.sort((a, b) => cmp(a.name.toLowerCase(), b.name.toLowerCase()) || cmp(norm(a.dir), norm(b.dir)));
}

/**
 * Drops root-fallback Python projects (no marker file, `.env` at a workspace root) whose root already
 * contains a project of another language at or under it, so a repo of that language with a stray
 * `.env` gets no bogus Python project.
 * @param python Discovered Python projects.
 * @param others Projects of the other languages.
 * @param workspaceRoots Absolute workspace folder paths.
 * @returns The Python projects without those fallback projects; marker-based projects are always kept.
 */
export function dropFallbackInClaimedRoots(
  python: ProjectInfo[],
  others: ProjectInfo[],
  workspaceRoots: string[],
): ProjectInfo[] {
  const roots = new Set(workspaceRoots.map(norm));
  return python.filter((p) => {
    const dir = norm(p.dir);
    const isFallback = roots.has(dir) && basename(p.projectFile).toLowerCase() === '.env';
    return !(isFallback && others.some((d) => norm(d.dir) === dir || norm(d.dir).startsWith(dir + '/')));
  });
}
