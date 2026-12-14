import * as vscode from 'vscode';
import type { Ecosystem } from '../ecosystem';
import { currentSettings, osEnvironment } from '../hostServices';
import { nodeFileSystem } from '../sources/fileSystem';
import { LaravelProvider } from './laravelProvider';
import { findLaravelProjects, LARAVEL_EXCLUDE_GLOB, LARAVEL_KIND, LARAVEL_MARKER_GLOB, ownsLaravelFileName } from './projectDiscovery';

/**
 * The Laravel ecosystem: the environment a Laravel application loads from its env file and the OS.
 * Registered before Python, so a Laravel root holding `.env` gets no Python fallback project.
 */
export const LARAVEL_ECOSYSTEM: Ecosystem = {
  kind: LARAVEL_KIND,
  tag: '[Laravel]',
  /** @inheritdoc */
  async discover() {
    const markers = await vscode.workspace.findFiles(LARAVEL_MARKER_GLOB, LARAVEL_EXCLUDE_GLOB);
    return findLaravelProjects(markers.map((u) => u.fsPath));
  },
  /** @inheritdoc */
  createProvider() {
    return new LaravelProvider({ fs: nodeFileSystem, osEnv: osEnvironment(), osEnvPolicy: currentSettings().osEnv });
  },
  /** @inheritdoc */
  ownsFileName: ownsLaravelFileName,
};
