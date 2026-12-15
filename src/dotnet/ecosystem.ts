import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { excludeGlob, isIgnoredBelowRoot } from '../discovery';
import type { Ecosystem } from '../ecosystem';
import { currentSettings, ignoredFolders, osEnvironment, settingsSource } from '../hostServices';
import type { ProjectInfo } from '../provider';
import { nodeFileSystem } from '../sources/fileSystem';
import { DotnetProvider } from './dotnetProvider';
import { readDotnetSettings } from './settings';

/** Kind of a .NET project. */
const DOTNET_KIND = 'dotnet';

/** Folders skipped when looking for `.csproj` files, unless `effectiveConfig.discovery.ignoredFolders` is set. */
export const IGNORED_FOLDERS: readonly string[] = ['bin', 'obj', 'node_modules'];

/**
 * Discovers .NET projects in the workspace: `.csproj` files whose directory contains `appsettings.json`.
 * @returns The discovered projects, sorted by name.
 */
async function discoverDotnetProjects(): Promise<ProjectInfo[]> {
  const ignored = ignoredFolders(IGNORED_FOLDERS);
  const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  // findFiles matches excludes case-sensitively on Linux, so the names are checked again here.
  const uris = (await vscode.workspace.findFiles('**/*.csproj', excludeGlob(ignored))).filter(
    (uri) => !isIgnoredBelowRoot(path.dirname(uri.fsPath), roots, ignored),
  );
  const projects: ProjectInfo[] = [];
  for (const uri of uris) {
    const dir = path.dirname(uri.fsPath);
    let names: [string, vscode.FileType][];
    try {
      names = await vscode.workspace.fs.readDirectory(vscode.Uri.file(dir));
    } catch {
      continue;
    }
    if (names.some(([name]) => name.toLowerCase() === 'appsettings.json')) {
      projects.push({
        id: uri.fsPath,
        name: path.basename(uri.fsPath, path.extname(uri.fsPath)),
        dir,
        projectFile: uri.fsPath,
        kind: DOTNET_KIND,
      });
    }
  }
  return projects.sort((a, b) => a.name.localeCompare(b.name));
}

/** The .NET ecosystem: `appsettings*.json`, user secrets, environment variables, launchSettings. */
export const DOTNET_ECOSYSTEM: Ecosystem = {
  kind: DOTNET_KIND,
  tag: '[.NET]',
  /** @inheritdoc */
  discover: () => discoverDotnetProjects(),
  /** @inheritdoc */
  createProvider: (project) =>
    new DotnetProvider({
      fs: nodeFileSystem,
      osEnv: osEnvironment(), osEnvPolicy: currentSettings().osEnv,
      platform: process.platform,
      homeDir: os.homedir(),
      jsonLayers: currentSettings().dotnet.jsonLayers,
      settings: readDotnetSettings(settingsSource(vscode.Uri.file(project.dir))),
    }),
};
