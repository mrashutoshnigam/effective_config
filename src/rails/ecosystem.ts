import * as vscode from 'vscode';
import type { Ecosystem } from '../ecosystem';
import { currentSettings, ignoredFolders, osEnvironment } from '../hostServices';
import { nodeFileSystem } from '../sources/fileSystem';
import { findRailsProjects, ownsRailsFileName, RAILS_KIND, IGNORED_FOLDERS } from './projectDiscovery';
import { RailsProvider } from './railsProvider';

/**
 * The Rails ecosystem: the environment dotenv-rails gives a Rails application. Registered before
 * Python, so a Rails root holding `.env` gets no Python fallback project.
 */
export const RAILS_ECOSYSTEM: Ecosystem = {
  kind: RAILS_KIND,
  tag: '[Rails]',
  markers: ['config/application.rb'],
  /** @inheritdoc */
  async discover(_found, markers) {
    const ignored = ignoredFolders(IGNORED_FOLDERS);
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    return findRailsProjects(markers, ignored, roots);
  },
  /** @inheritdoc */
  createProvider() {
    return new RailsProvider({ fs: nodeFileSystem, osEnv: osEnvironment(), osEnvPolicy: currentSettings().osEnv });
  },
  /** @inheritdoc */
  ownsFileName: ownsRailsFileName,
};
