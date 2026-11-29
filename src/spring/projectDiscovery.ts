import type { ProjectInfo } from '../provider';
import type { FileSystem } from '../sources/fileSystem';

/** Kind of a Spring Boot project. */
export const SPRING_KIND = 'spring';

/** Workspace glob matching every Maven/Gradle build file. */
export const SPRING_MARKER_GLOB = '**/{pom.xml,build.gradle,build.gradle.kts}';

/** Workspace glob excluding build output and dependency folders. */
export const SPRING_EXCLUDE_GLOB = '**/{node_modules,target,build,.gradle,bin,out}/**';

/** Folder names under which build files are not projects (compared case-insensitively). */
const IGNORED_FOLDERS: string[] = ['node_modules', 'target', 'build', '.gradle', 'bin', 'out'];

/** Build file names in preference order when several share a directory. */
const BUILD_FILES: string[] = ['pom.xml', 'build.gradle.kts', 'build.gradle'];

/** Config locations relative to the project directory (a trailing empty entry is the directory itself). */
const CONFIG_DIRS: string[] = ['src/main/resources', 'src/main/resources/config', '', 'config'];

/** Matches `application`/`bootstrap` config file names, including profile variants like `application-dev.yml`. */
const CONFIG_FILE = /^(application|bootstrap)(-[^/\\]+)?\.(properties|ya?ml)$/i;

/** Splits a path at its last separator (either kind). */
function splitPath(p: string): { dir: string; base: string } {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i < 0 ? { dir: '', base: p } : { dir: p.slice(0, i), base: p.slice(i + 1) };
}

/** Normalizes a path for comparison: forward slashes, lower case, no trailing slash. */
function norm(p: string): string {
  const s = p.replace(/\\/g, '/').toLowerCase();
  return s.length > 1 && s.endsWith('/') ? s.slice(0, -1) : s;
}

/**
 * Tells whether a directory lies inside an ignored folder, looking only at the segments below the
 * deepest workspace root containing it (all segments when no root does).
 * @param dir Directory to check.
 * @param roots Normalized workspace roots.
 * @returns True when a segment below the root is an ignored folder.
 */
function isIgnored(dir: string, roots: string[]): boolean {
  const nd = norm(dir);
  const root = roots.filter((r) => nd === r || nd.startsWith(r + '/')).sort((a, b) => b.length - a.length)[0];
  const below = root === undefined ? nd : nd.slice(root.length);
  return below.split('/').some((segment) => IGNORED_FOLDERS.includes(segment));
}

/**
 * Reads the project's own `artifactId` from a `pom.xml`, ignoring the one inside `<parent>`.
 * @param pomXml Contents of the pom.
 * @returns The trimmed artifactId, or undefined when the project declares none.
 */
export function readArtifactId(pomXml: string): string | undefined {
  const withoutParent = pomXml.replace(/<parent\b[^>]*>[\s\S]*?<\/parent\s*>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  const match = /<artifactId\s*>([^<]*)<\/artifactId\s*>/i.exec(withoutParent);
  const id = match?.[1]?.trim();
  return id ? id : undefined;
}

/**
 * Tells whether a directory holds an `application.*` or `bootstrap.*` file in any config location.
 * @param dir Project directory.
 * @param fs File system used to list directories.
 * @returns True when a config file exists.
 */
async function hasSpringConfig(dir: string, fs: FileSystem): Promise<boolean> {
  for (const sub of CONFIG_DIRS) {
    const names = await fs.listDir(sub === '' ? dir : `${dir}/${sub}`);
    if (names.some((n) => CONFIG_FILE.test(n))) {
      return true;
    }
  }
  return false;
}

/**
 * Finds Spring Boot projects: directories with a Maven/Gradle build file and an `application.*` or
 * `bootstrap.*` file in a standard config location, outside ignored folders.
 * @param markerPaths Absolute paths of build files found in the workspace.
 * @param workspaceRoots Absolute workspace folder paths; ignored folders are only checked below them.
 * @param fs File system used to list directories and read poms.
 * @returns Projects of {@link SPRING_KIND}, one per directory, identified by the preferred build file
 * (`pom.xml` over `build.gradle.kts` over `build.gradle`) and named by artifactId or directory, sorted by name.
 */
export async function findSpringProjects(markerPaths: string[], workspaceRoots: string[], fs: FileSystem): Promise<ProjectInfo[]> {
  const roots = workspaceRoots.map(norm);
  const byDir = new Map<string, string>();
  for (const marker of markerPaths) {
    const { dir, base } = splitPath(marker);
    const rank = BUILD_FILES.indexOf(base.toLowerCase());
    if (rank < 0 || isIgnored(dir, roots)) {
      continue;
    }
    const current = byDir.get(dir);
    if (current === undefined || rank < BUILD_FILES.indexOf(splitPath(current).base.toLowerCase())) {
      byDir.set(dir, marker);
    }
  }
  const projects: ProjectInfo[] = [];
  for (const [dir, projectFile] of byDir) {
    if (!(await hasSpringConfig(dir, fs))) {
      continue;
    }
    const pom = splitPath(projectFile).base.toLowerCase() === 'pom.xml' ? await fs.readFile(projectFile) : undefined;
    const name = (pom === undefined ? undefined : readArtifactId(pom)) ?? splitPath(dir).base;
    projects.push({ id: projectFile, name, dir, projectFile, kind: SPRING_KIND });
  }
  return projects.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Tells whether a file belongs to a Spring project.
 * @param fileName File name without directory.
 * @returns True for application/bootstrap config files (including profile variants) and Maven/Gradle build files.
 */
export function ownsSpringFileName(fileName: string): boolean {
  return CONFIG_FILE.test(fileName) || BUILD_FILES.includes(fileName.toLowerCase());
}
