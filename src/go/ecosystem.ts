import * as vscode from 'vscode';
import type { Ecosystem } from '../ecosystem';
import { currentSettings, osEnvironment, settingsSource } from '../hostServices';
import { nodeFileSystem } from '../sources/fileSystem';
import { findViperProjects, GO_EXCLUDE_GLOB, GO_KIND, GO_MARKER_GLOB, ownsGoFileName } from './projectDiscovery';
import { readViperSettings } from './settings';
import { ViperProvider } from './viperProvider';

/**
 * The Go ecosystem: the settings a Viper-based Go module sees. Only modules requiring Viper are
 * projects. Registered before Python.
 */
export const GO_ECOSYSTEM: Ecosystem = {
  kind: GO_KIND,
  tag: '[Go]',
  /** @inheritdoc */
  async discover() {
    const markers = await vscode.workspace.findFiles(GO_MARKER_GLOB, GO_EXCLUDE_GLOB);
    return findViperProjects(markers.map((u) => u.fsPath), nodeFileSystem);
  },
  /** @inheritdoc */
  createProvider(project) {
    const settings = readViperSettings(settingsSource(vscode.Uri.file(project.dir)));
    const workspaceRoot = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project.dir))?.uri.fsPath;
    return new ViperProvider({ fs: nodeFileSystem, osEnv: osEnvironment(), osEnvPolicy: currentSettings().osEnv, settings, workspaceRoot });
  },
  /** @inheritdoc */
  ownsFileName: ownsGoFileName,
};
