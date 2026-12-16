import * as vscode from 'vscode';
import type { Ecosystem } from '../ecosystem';
import { ignoredFolders, settingsSource } from '../hostServices';
import { nodeFileSystem } from '../sources/fileSystem';
import { HelmProvider } from './helmProvider';
import { CHART_FILE, findHelmProjects, HELM_KIND, ownsHelmFileName, IGNORED_FOLDERS } from './projectDiscovery';
import { readHelmSettings } from './settings';

/**
 * The Helm ecosystem: the values a chart's templates receive. Registered before Python, so a chart
 * folder that also holds `.env` gets no Python fallback project.
 */
export const HELM_ECOSYSTEM: Ecosystem = {
  kind: HELM_KIND,
  tag: '[Helm]',
  markers: [CHART_FILE],
  /** @inheritdoc */
  async discover(_found, markers) {
    const ignored = ignoredFolders(IGNORED_FOLDERS);
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    return findHelmProjects(markers, ignored, roots);
  },
  /** @inheritdoc */
  createProvider(project) {
    const { valueFiles, set } = readHelmSettings(settingsSource(vscode.Uri.file(project.dir)));
    return new HelmProvider({ fs: nodeFileSystem, valueFiles, set });
  },
  /** @inheritdoc */
  ownsFileName: ownsHelmFileName,
};
