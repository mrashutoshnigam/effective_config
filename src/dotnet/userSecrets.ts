import * as path from 'node:path';
import type { Diagnostic } from '../engine/types';
import type { FileSystem } from '../sources/fileSystem';

/** File MSBuild imports into every project below its folder. */
const SHARED_PROPS_FILE = 'Directory.Build.props';

/**
 * Extracts `<UserSecretsId>` from MSBuild file text, ignoring XML comments.
 * @param msbuildText Contents of a `.csproj` or `Directory.Build.props`.
 * @returns The trimmed id (first occurrence), empty when the element is blank, or undefined when it is absent.
 */
export function readUserSecretsId(msbuildText: string): string | undefined {
  const match = /<UserSecretsId\s*(?:\/>|>([\s\S]*?)<\/UserSecretsId\s*>)/i.exec(msbuildText.replace(/<!--[\s\S]*?-->/g, ''));
  return match ? (match[1] ?? '').trim() : undefined;
}

/** Result of {@link findUserSecretsId}. */
export interface UserSecretsIdLookup {
  /** The id; undefined when there is none or it cannot be evaluated. */
  id?: string;
  /** An info when the id uses an MSBuild property that is not evaluated. */
  diagnostics: Diagnostic[];
  /** Paths of the `Directory.Build.props` files that decide the id, existing or not. */
  watchPaths: string[];
}

/**
 * Finds a project's `UserSecretsId` as MSBuild does: the project file wins, even with a blank element, else the
 * nearest `Directory.Build.props` going up from the project folder. `$(MSBuildProjectName)` is expanded.
 * Conditions and imports are not evaluated.
 * @param fs File system used for the reads.
 * @param projectFile Absolute path of the `.csproj`.
 * @returns The id, diagnostics and the props files to watch.
 */
export async function findUserSecretsId(fs: FileSystem, projectFile: string): Promise<UserSecretsIdLookup> {
  const watchPaths: string[] = [];
  const projectText = await fs.readFile(projectFile);
  let source = projectFile;
  let raw = projectText === undefined ? undefined : readUserSecretsId(projectText);
  for (let dir = path.dirname(projectFile), previous = ''; raw === undefined && dir !== previous; previous = dir, dir = path.dirname(dir)) {
    source = path.join(dir, SHARED_PROPS_FILE);
    watchPaths.push(source);
    // A folder above the workspace may be unreadable; MSBuild then finds no file there either.
    const text = await fs.readFile(source).catch(() => undefined);
    if (text !== undefined) {
      raw = readUserSecretsId(text) ?? '';
    }
  }
  const id = raw?.replace(/\$\(MSBuildProjectName\)/gi, () => path.basename(projectFile, path.extname(projectFile)));
  if (!id) {
    return { diagnostics: [], watchPaths };
  }
  if (id.includes('$(')) {
    const message = `UserSecretsId '${id}' in ${source} uses an MSBuild property that is not evaluated; user secrets are not shown`;
    return { diagnostics: [{ severity: 'info', message }], watchPaths };
  }
  return { id, diagnostics: [], watchPaths };
}

/**
 * Computes where .NET stores the user secrets file for an id.
 * @param id The `UserSecretsId`.
 * @param platform Host platform; `win32` uses `%APPDATA%\Microsoft\UserSecrets`, others `~/.microsoft/usersecrets`.
 * @param env Environment variables (`APPDATA` is read on Windows, falling back to `<home>\AppData\Roaming`).
 * @param homeDir The user's home directory.
 * @returns The path of `secrets.json`, using the platform's separators.
 */
export function userSecretsPath(
  id: string,
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  homeDir: string,
): string {
  if (platform === 'win32') {
    const appData = env.APPDATA || path.win32.join(homeDir, 'AppData', 'Roaming');
    return path.win32.join(appData, 'Microsoft', 'UserSecrets', id, 'secrets.json');
  }
  return path.posix.join(homeDir, '.microsoft', 'usersecrets', id, 'secrets.json');
}
