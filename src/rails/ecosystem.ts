import * as vscode from 'vscode';
import { excludeGlob } from '../discovery';
import type { Ecosystem } from '../ecosystem';
import { currentSettings, ignoredFolders, osEnvironment } from '../hostServices';
import { nodeFileSystem } from '../sources/fileSystem';
import { findRailsProjects, ownsRailsFileName, RAILS_KIND, RAILS_MARKER_GLOB, IGNORED_FOLDERS } from './projectDiscovery';
import { RailsProvider } from './railsProvider';

/**
 * The Rails ecosystem: the environment dotenv-rails gives a Rails application. Registered before
 * Python, so a Rails root holding `.env` gets no Python fallback project.
 */
export const RAILS_ECOSYSTEM: Ecosystem = {
  kind: RAILS_KIND,
  tag: '[Rails]',
  /** @inheritdoc */
  async discover() {
    const ignored = ignoredFolders(IGNORED_FOLDERS);
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    // Every marker lies in `config`; excluding that name here would hide all applications. The finder still checks it.
    const markers = await vscode.workspace.findFiles(RAILS_MARKER_GLOB, excludeGlob(ignored.filter((f) => f.toLowerCase() !== 'config')));
    return findRailsProjects(markers.map((u) => u.fsPath), ignored, roots);
  },
  /** @inheritdoc */
  createProvider() {
    return new RailsProvider({ fs: nodeFileSystem, osEnv: osEnvironment(), osEnvPolicy: currentSettings().osEnv });
  },
  /** @inheritdoc */
  ownsFileName: ownsRailsFileName,
};
