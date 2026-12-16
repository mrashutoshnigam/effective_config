import * as vscode from 'vscode';
import type { Ecosystem } from '../ecosystem';
import { ignoredFolders, currentSettings, osEnvironment } from '../hostServices';
import { nodeFileSystem } from '../sources/fileSystem';
import { PYTHON_KIND, dropFallbackInClaimedRoots, findPythonProjects, IGNORED_FOLDERS, PYTHON_MARKERS } from './projectDiscovery';
import { PythonProvider } from './pythonProvider';

/** Matches `.env` and `.env.*` file names (case-insensitive). */
const ENV_FILE_NAME = /^\.env(\..*)?$/i;

/**
 * The Python ecosystem: `.env` layers, OS environment, launch.json. Register it after the other
 * languages, because its fallback project gives way to the projects they found.
 */
export const PYTHON_ECOSYSTEM: Ecosystem = {
  kind: PYTHON_KIND,
  tag: '[Python]',
  markers: PYTHON_MARKERS,
  /** @inheritdoc */
  async discover(found, markers) {
    const ignored = ignoredFolders(IGNORED_FOLDERS);
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    const python = await findPythonProjects(markers, roots, nodeFileSystem, ignored);
    return dropFallbackInClaimedRoots(python, found, roots);
  },
  /** @inheritdoc */
  createProvider(project) {
    const python = currentSettings().python;
    return new PythonProvider({
      fs: nodeFileSystem,
      osEnv: osEnvironment(), osEnvPolicy: currentSettings().osEnv,
      workspaceRoot: vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project.dir))?.uri.fsPath ?? project.dir,
      ...python,
    });
  },
  /** @inheritdoc */
  ownsFileName: (fileName) => ENV_FILE_NAME.test(fileName),
};
