import * as vscode from 'vscode';
import type { Ecosystem } from '../ecosystem';
import { currentSettings, ignoredFolders, osEnvironment } from '../hostServices';
import { nodeFileSystem } from '../sources/fileSystem';
import { BUILD_FILES, findSpringProjects, ownsSpringFileName, SPRING_KIND, IGNORED_FOLDERS } from './projectDiscovery';
import { SpringProvider } from './springProvider';

/**
 * The Spring Boot ecosystem: the effective configuration of a Maven or Gradle project. Registered before
 * Python, so a Spring project directory gets no Python fallback project.
 */
export const SPRING_ECOSYSTEM: Ecosystem = {
  kind: SPRING_KIND,
  tag: '[Spring]',
  markers: BUILD_FILES,
  /** @inheritdoc */
  async discover(_found, markers) {
    const ignored = ignoredFolders(IGNORED_FOLDERS);
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    return findSpringProjects(markers, roots, nodeFileSystem, ignored);
  },
  /** @inheritdoc */
  createProvider(project) {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project.dir));
    return new SpringProvider({ fs: nodeFileSystem, osEnv: osEnvironment(), osEnvPolicy: currentSettings().osEnv, workspaceFolder: folder?.uri.fsPath });
  },
  /** @inheritdoc */
  ownsFileName: ownsSpringFileName,
};
