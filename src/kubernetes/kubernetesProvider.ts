import * as path from 'node:path';
import type { Diagnostic } from '../engine/types';
import type { ConfigProvider, LayerBuild, ProjectDescription, ProjectInfo, Selection } from '../provider';
import type { FileSystem } from '../sources/fileSystem';
import { buildContainerLayers } from './containerEnv';
import { readManifests, type ContainerSpec, type ManifestSet } from './manifests';
import { isTemplated, MAX_MANIFEST_CHARS } from './projectDiscovery';

/** Construction options of {@link KubernetesProvider}. */
export interface KubernetesProviderOptions {
  /** File system used for all reads. */
  fs: FileSystem;
}

/** Merge label shown in the panel. */
const MERGE_LABEL = 'Simulated — kubelet container env (envFrom in order, then env; env wins)';

/** The only environment: manifests are read as they are written. */
const ENVIRONMENT = 'manifests';

/** Files whose changes rebuild the panel, relative to the manifest folder. */
const WATCH_GLOBS: readonly string[] = ['*.yaml', '*.yml'];

/** The manifests of a folder. */
interface LoadedFolder {
  /** Containers and data objects of every file, files in name order. */
  manifests: ManifestSet;
  /** Absolute paths of the YAML files of the folder. */
  files: string[];
}

/**
 * Builds the picker label of a container.
 * @param container The container.
 * @returns `Kind/name › container`, `› init:name` for an init container, ` (namespace)` when the
 * workload names one.
 */
export function containerLabel(container: ContainerSpec): string {
  const name = container.init ? `init:${container.name}` : container.name;
  return `${container.workload} › ${name}${container.namespace ? ` (${container.namespace})` : ''}`;
}

/**
 * Simulates the environment the kubelet gives one container of a static workload manifest. The profile
 * picker lists the containers of every workload in the folder; ConfigMaps and Secrets are looked up in
 * the YAML files of the same folder.
 */
export class KubernetesProvider implements ConfigProvider {
  /**
   * Creates the provider.
   * @param options File access.
   */
  constructor(private readonly options: KubernetesProviderOptions) {}

  /**
   * Reads every YAML file of the project folder. Templated files and files above
   * {@link MAX_MANIFEST_CHARS} are skipped with an info.
   * @param project The project.
   * @returns The manifests and the files.
   */
  private async load(project: ProjectInfo): Promise<LoadedFolder> {
    const { fs } = this.options;
    const names = (await fs.listDir(project.dir)).filter((n) => /\.ya?ml$/i.test(n)).sort((a, b) => a.localeCompare(b));
    const manifests: ManifestSet = { containers: [], resources: [], diagnostics: [] };
    const files = names.map((n) => path.join(project.dir, n));
    for (const [i, file] of files.entries()) {
      const text = await fs.readFile(file);
      if (text === undefined) {
        continue;
      }
      if (isTemplated(text) || text.length > MAX_MANIFEST_CHARS) {
        const why = isTemplated(text) ? 'holds template syntax' : `is larger than ${MAX_MANIFEST_CHARS} characters`;
        manifests.diagnostics.push({ severity: 'info', message: `${names[i]} ${why} and is not read` });
        continue;
      }
      const read = readManifests(text, file);
      manifests.containers.push(...read.containers);
      manifests.resources.push(...read.resources);
      manifests.diagnostics.push(...read.diagnostics);
    }
    return { manifests, files };
  }

  /** @inheritdoc */
  async describe(project: ProjectInfo): Promise<ProjectDescription> {
    const { manifests } = await this.load(project);
    const profiles = [...new Set(manifests.containers.map(containerLabel))];
    return {
      profiles,
      environments: [ENVIRONMENT],
      profileEnvironments: Object.fromEntries(profiles.map((p) => [p, ENVIRONMENT])),
      defaultSelection: profiles.length > 0 ? { profile: profiles[0], environment: ENVIRONMENT } : { environment: ENVIRONMENT },
      mergeLabel: MERGE_LABEL,
      envVarSeparator: '__',
      watchGlobs: [...WATCH_GLOBS],
    };
  }

  /** @inheritdoc */
  async buildLayers(project: ProjectInfo, selection: Selection): Promise<LayerBuild> {
    const { manifests, files } = await this.load(project);
    const diagnostics: Diagnostic[] = [...manifests.diagnostics];
    const label = selection.profile ?? (manifests.containers[0] ? containerLabel(manifests.containers[0]) : undefined);
    if (label === undefined) {
      return { layers: [], diagnostics, watchPaths: files };
    }
    const container = manifests.containers.find((c) => containerLabel(c) === label);
    if (!container) {
      diagnostics.push({ severity: 'error', message: `container '${label}' is not in the manifests of this folder` });
      return { layers: [], diagnostics, watchPaths: files };
    }
    const built = buildContainerLayers(container, manifests.resources, project.dir);
    return { layers: built.layers, diagnostics: [...diagnostics, ...built.diagnostics], watchPaths: files };
  }
}
