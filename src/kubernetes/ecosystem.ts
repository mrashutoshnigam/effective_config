import * as vscode from 'vscode';
import { ignoredFolders } from '../hostServices';
import { excludeGlob } from '../discovery';
import type { Ecosystem } from '../ecosystem';
import { nodeFileSystem } from '../sources/fileSystem';
import { KubernetesProvider } from './kubernetesProvider';
import {
  findKubernetesProjects,
  KUBERNETES_CANDIDATE_GLOB,
  KUBERNETES_EXCLUDE_GLOB,
  KUBERNETES_KIND,
  MAX_CANDIDATE_FILES,
  MAX_MANIFEST_CHARS,
  IGNORED_FOLDERS,
} from './projectDiscovery';

/**
 * Keeps the candidates small enough to read, using their size on disk so large YAML files are never
 * loaded during discovery.
 * @param uris Candidate files.
 * @returns Paths of the files of at most {@link MAX_MANIFEST_CHARS} bytes.
 */
async function smallFiles(uris: vscode.Uri[]): Promise<string[]> {
  const sizes = await Promise.all(uris.map((u) => Promise.resolve(vscode.workspace.fs.stat(u)).then((s) => s.size, () => Infinity)));
  return uris.filter((_, i) => sizes[i] <= MAX_MANIFEST_CHARS).map((u) => u.fsPath);
}

/**
 * The Kubernetes ecosystem: the environment one container of a static workload manifest receives.
 * Registered before Python. Manifests have no fixed file name, so it claims no file names.
 */
export const KUBERNETES_ECOSYSTEM: Ecosystem = {
  kind: KUBERNETES_KIND,
  tag: '[K8s]',
  /** @inheritdoc */
  async discover() {
    const ignored = ignoredFolders(IGNORED_FOLDERS);
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    const candidates = await vscode.workspace.findFiles(KUBERNETES_CANDIDATE_GLOB, excludeGlob(ignored), MAX_CANDIDATE_FILES);
    return findKubernetesProjects(await smallFiles(candidates), nodeFileSystem, ignored, roots);
  },
  /** @inheritdoc */
  createProvider() {
    return new KubernetesProvider({ fs: nodeFileSystem });
  },
};
