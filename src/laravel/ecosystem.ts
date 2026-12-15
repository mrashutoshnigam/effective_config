import * as vscode from 'vscode';
import { excludeGlob } from '../discovery';
import type { Ecosystem } from '../ecosystem';
import { currentSettings, ignoredFolders, osEnvironment } from '../hostServices';
import { nodeFileSystem } from '../sources/fileSystem';
import { LaravelProvider } from './laravelProvider';
import { findLaravelProjects, LARAVEL_KIND, LARAVEL_MARKER_GLOB, ownsLaravelFileName, IGNORED_FOLDERS } from './projectDiscovery';

/**
 * The Laravel ecosystem: the environment a Laravel application loads from its env file and the OS.
 * Registered before Python, so a Laravel root holding `.env` gets no Python fallback project.
 */
export const LARAVEL_ECOSYSTEM: Ecosystem = {
  kind: LARAVEL_KIND,
  tag: '[Laravel]',
  /** @inheritdoc */
  async discover() {
    const ignored = ignoredFolders(IGNORED_FOLDERS);
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    const markers = await vscode.workspace.findFiles(LARAVEL_MARKER_GLOB, excludeGlob(ignored));
    return findLaravelProjects(markers.map((u) => u.fsPath), ignored, roots);
  },
  /** @inheritdoc */
  createProvider() {
    return new LaravelProvider({ fs: nodeFileSystem, osEnv: osEnvironment(), osEnvPolicy: currentSettings().osEnv });
  },
  /** @inheritdoc */
  ownsFileName: ownsLaravelFileName,
};
