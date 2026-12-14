import * as vscode from 'vscode';
import type { Ecosystem } from '../ecosystem';
import { currentSettings, osEnvironment } from '../hostServices';
import { nodeFileSystem } from '../sources/fileSystem';
import { findRailsProjects, ownsRailsFileName, RAILS_EXCLUDE_GLOB, RAILS_KIND, RAILS_MARKER_GLOB } from './projectDiscovery';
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
    const markers = await vscode.workspace.findFiles(RAILS_MARKER_GLOB, RAILS_EXCLUDE_GLOB);
    return findRailsProjects(markers.map((u) => u.fsPath));
  },
  /** @inheritdoc */
  createProvider() {
    return new RailsProvider({ fs: nodeFileSystem, osEnv: osEnvironment(), osEnvPolicy: currentSettings().osEnv });
  },
  /** @inheritdoc */
  ownsFileName: ownsRailsFileName,
};
