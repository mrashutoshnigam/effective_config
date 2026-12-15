import * as vscode from 'vscode';
import { excludeGlob } from '../discovery';
import type { Ecosystem } from '../ecosystem';
import { ignoredFolders, osEnvironment, settingsSource } from '../hostServices';
import { nodeFileSystem } from '../sources/fileSystem';
import { ComposeProvider } from './composeProvider';
import { COMPOSE_EXCLUDE_GLOB, COMPOSE_KIND, COMPOSE_MARKER_GLOB, findComposeProjects, ownsComposeFileName, IGNORED_FOLDERS } from './projectDiscovery';
import { readComposeSettings } from './settings';

/**
 * The Docker Compose ecosystem: the environment one service's container receives. Registered before
 * Python, so a workspace root holding `compose.yaml` and `.env` gets no Python fallback project.
 */
export const COMPOSE_ECOSYSTEM: Ecosystem = {
  kind: COMPOSE_KIND,
  tag: '[Compose]',
  /** @inheritdoc */
  async discover() {
    const ignored = ignoredFolders(IGNORED_FOLDERS);
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    const markers = await vscode.workspace.findFiles(COMPOSE_MARKER_GLOB, excludeGlob(ignored));
    return findComposeProjects(markers.map((u) => u.fsPath), ignored, roots);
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
