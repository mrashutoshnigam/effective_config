import * as vscode from 'vscode';
import type { Ecosystem } from '../ecosystem';
import { currentSettings, ignoredFolders, osEnvironment, settingsSource } from '../hostServices';
import { nodeFileSystem } from '../sources/fileSystem';
import { ConfigRsProvider } from './configRsProvider';
import { findConfigRsProjects, ownsRustFileName, RUST_KIND, IGNORED_FOLDERS } from './projectDiscovery';
import { readConfigRsSettings } from './settings';

/**
 * The Rust ecosystem: the configuration config-rs builds for a crate. Only crates depending on `config`
 * are projects. Registered before Python.
 */
export const RUST_ECOSYSTEM: Ecosystem = {
  kind: RUST_KIND,
  tag: '[Rust]',
  markers: ['Cargo.toml'],
  /** @inheritdoc */
  async discover(_found, markers) {
    const ignored = ignoredFolders(IGNORED_FOLDERS);
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    return findConfigRsProjects(markers, nodeFileSystem, ignored, roots);
  },
  /** @inheritdoc */
  createProvider(project) {
    const settings = readConfigRsSettings(settingsSource(vscode.Uri.file(project.dir)));
    return new ConfigRsProvider({ fs: nodeFileSystem, osEnv: osEnvironment(), osEnvPolicy: currentSettings().osEnv, settings });
  },
  /** @inheritdoc */
  ownsFileName: ownsRustFileName,
};
