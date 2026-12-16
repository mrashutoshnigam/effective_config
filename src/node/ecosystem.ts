import * as vscode from 'vscode';
import type { Ecosystem } from '../ecosystem';
import { currentSettings, ignoredFolders, osEnvironment, settingsSource } from '../hostServices';
import { nodeFileSystem } from '../sources/fileSystem';
import { NodeProvider } from './nodeProvider';
import { IGNORED_FOLDERS, NODE_KIND, NODE_MARKER, findNodeProjects } from './projectDiscovery';
import { readNodeSettings } from './settings';

/**
 * The Node ecosystem: `.env` layers in the order of the framework found in `package.json`, and the
 * OS environment. Registered before Python, so a workspace root holding `package.json` and `.env`
 * gets no Python fallback project.
 */
export const NODE_ECOSYSTEM: Ecosystem = {
  kind: NODE_KIND,
  tag: '[Node]',
  markers: [NODE_MARKER],
  /** @inheritdoc */
  async discover(_found, markers) {
    const ignored = ignoredFolders(IGNORED_FOLDERS);
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    return findNodeProjects(markers, roots, nodeFileSystem, ignored);
  },
  /** @inheritdoc */
  createProvider() {
    return new NodeProvider({ fs: nodeFileSystem, osEnv: osEnvironment(), osEnvPolicy: currentSettings().osEnv, ...readNodeSettings(settingsSource()) });
  },
  /** @inheritdoc */
  ownsFileName: (fileName) => fileName.toLowerCase() === NODE_MARKER,
};
