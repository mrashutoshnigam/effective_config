import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { isIgnoredBelowRoot } from '../discovery';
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
 * Discovers .NET projects: `.csproj` files whose directory contains `appsettings.json`.
 * @param markers Marker files of every ecosystem.
 * @returns The discovered projects, sorted by name.
 */
async function discoverDotnetProjects(markers: string[]): Promise<ProjectInfo[]> {
  const ignored = ignoredFolders(IGNORED_FOLDERS);
  const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  const projectFiles = markers.filter((file) => /\.csproj$/i.test(file) && !isIgnoredBelowRoot(path.dirname(file), roots, ignored));
  const projects: ProjectInfo[] = [];
  for (const projectFile of projectFiles) {
    const dir = path.dirname(projectFile);
    let names: [string, vscode.FileType][];
    try {
      names = await vscode.workspace.fs.readDirectory(vscode.Uri.file(dir));
    } catch {
      continue;
    }
    if (names.some(([name]) => name.toLowerCase() === 'appsettings.json')) {
      projects.push({
        id: projectFile,
        name: path.basename(projectFile, path.extname(projectFile)),
        dir,
        projectFile,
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
  markers: ['*.csproj'],
  /** @inheritdoc */
  discover: (_found, markers) => discoverDotnetProjects(markers),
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
