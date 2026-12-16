import * as vscode from 'vscode';
import type { Ecosystem } from '../ecosystem';
import { ignoredFolders, osEnvironment, settingsSource } from '../hostServices';
import { nodeFileSystem } from '../sources/fileSystem';
import { PRIMARY_COMPOSE_FILES } from './composeFiles';
import { ComposeProvider } from './composeProvider';
import { COMPOSE_KIND, findComposeProjects, ownsComposeFileName, IGNORED_FOLDERS } from './projectDiscovery';
import { readComposeSettings } from './settings';

/**
 * The Docker Compose ecosystem: the environment one service's container receives. Registered before
 * Python, so a workspace root holding `compose.yaml` and `.env` gets no Python fallback project.
 */
export const COMPOSE_ECOSYSTEM: Ecosystem = {
  kind: COMPOSE_KIND,
  tag: '[Compose]',
  markers: PRIMARY_COMPOSE_FILES,
  /** @inheritdoc */
  async discover(_found, markers) {
    const ignored = ignoredFolders(IGNORED_FOLDERS);
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    return findComposeProjects(markers, ignored, roots);
  },
  /** @inheritdoc */
  createProvider(project) {
    const { files } = readComposeSettings(settingsSource(vscode.Uri.file(project.dir)));
    const workspaceRoots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    return new ComposeProvider({ fs: nodeFileSystem, osEnv: osEnvironment(), files, workspaceRoots });
  },
  /** @inheritdoc */
  ownsFileName: ownsComposeFileName,
};
