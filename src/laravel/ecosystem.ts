import * as vscode from 'vscode';
import type { Ecosystem } from '../ecosystem';
import { currentSettings, ignoredFolders, osEnvironment } from '../hostServices';
import { nodeFileSystem } from '../sources/fileSystem';
import { LaravelProvider } from './laravelProvider';
import { ARTISAN_FILE, findLaravelProjects, LARAVEL_KIND, ownsLaravelFileName, IGNORED_FOLDERS } from './projectDiscovery';

/**
 * The Laravel ecosystem: the environment a Laravel application loads from its env file and the OS.
 * Registered before Python, so a Laravel root holding `.env` gets no Python fallback project.
 */
export const LARAVEL_ECOSYSTEM: Ecosystem = {
  kind: LARAVEL_KIND,
  tag: '[Laravel]',
  markers: [ARTISAN_FILE],
  /** @inheritdoc */
  async discover(_found, markers) {
    const ignored = ignoredFolders(IGNORED_FOLDERS);
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    return findLaravelProjects(markers, ignored, roots);
  },
  /** @inheritdoc */
  createProvider() {
    return new LaravelProvider({ fs: nodeFileSystem, osEnv: osEnvironment(), osEnvPolicy: currentSettings().osEnv });
  },
  /** @inheritdoc */
  ownsFileName: ownsLaravelFileName,
};
