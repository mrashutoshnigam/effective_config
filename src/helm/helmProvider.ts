import * as path from 'node:path';
import type { Diagnostic } from '../engine/types';
import type { ConfigProvider, LayerBuild, ProjectDescription, ProjectInfo, Selection } from '../provider';
import { isSecretPattern } from '../sources/fileLayers';
import type { FileSystem } from '../sources/fileSystem';
import { CHART_FILE, DEFAULT_VALUES_FILE, listValuesFiles } from './projectDiscovery';
import { parseSetValues } from './setValues';
import { applyReplaceMerge, yamlValuesSource, type ValuesLayerInfo, type ValuesSource } from '../sources/structuredValues';

/** Construction options of {@link HelmProvider}. */
export interface HelmProviderOptions {
  /** File system used for all reads. */
  fs: FileSystem;
  /** `effectiveConfig.helm.valueFiles`: more `-f` files, relative to the chart folder, lowest priority first. */
  valueFiles: string[];
  /** `effectiveConfig.helm.set`: `--set` values, in order. */
  set: string[];
}

/**
 * Resolves a values file path against the chart folder, as Helm resolves `-f` against the working folder.
 * @param chartDir The chart folder.
 * @param file Absolute path, or a path relative to the chart folder.
 * @returns The normalized absolute path.
 */
function resolveFrom(chartDir: string, file: string): string {
  return path.isAbsolute(file) ? path.normalize(file) : path.join(chartDir, file);
}

/** Merge label shown in the panel. */
const MERGE_LABEL = 'Simulated — helm install (values.yaml, -f files, --set; lists replace, maps merge)';

/** Files whose changes rebuild the panel, relative to the chart folder. */
const WATCH_GLOBS: readonly string[] = [CHART_FILE, DEFAULT_VALUES_FILE, 'values-*.yaml', 'values-*.yml', 'values.*.yaml', 'values.*.yml'];

/**
 * Simulates the values `helm install` hands a chart's templates: the chart's `values.yaml`, the values
 * file picked in the environment dropdown, `effectiveConfig.helm.valueFiles` and `effectiveConfig.helm.set`,
 * coalesced with Helm's rules (see {@link applyReplaceMerge}). Templates are not rendered.
 */
export class HelmProvider implements ConfigProvider {
  /**
   * Creates the provider.
   * @param options File access and the Helm settings.
   */
  constructor(private readonly options: HelmProviderOptions) {}

  /** @inheritdoc */
  async describe(project: ProjectInfo): Promise<ProjectDescription> {
    const overlays = listValuesFiles(await this.options.fs.listDir(project.dir));
    return {
      profiles: [],
      environments: [DEFAULT_VALUES_FILE, ...overlays],
      profileEnvironments: {},
      defaultSelection: { environment: DEFAULT_VALUES_FILE },
      mergeLabel: MERGE_LABEL,
      envVarSeparator: '__',
      watchGlobs: [...WATCH_GLOBS],
      keyStyle: 'dotted',
    };
  }

  /** @inheritdoc */
  async buildLayers(project: ProjectInfo, selection: Selection): Promise<LayerBuild> {
    const { fs, valueFiles, set } = this.options;
    const diagnostics: Diagnostic[] = [];
    const overlays = listValuesFiles(await fs.listDir(project.dir));
    const watchPaths = new Set<string>([CHART_FILE, DEFAULT_VALUES_FILE, ...overlays].map((name) => path.join(project.dir, name)));

    const sources: ValuesSource[] = [];
    const defaults = await this.readValues(project, DEFAULT_VALUES_FILE, 'helmValues', 0, diagnostics);
    if (defaults === undefined) {
      diagnostics.push({ severity: 'info', message: 'the chart has no values.yaml' });
    }
    // The chart defaults stay the first source even when missing, since nulls only delete above them.
    sources.push(defaults ?? { layer: { id: 'helmValues:0', label: DEFAULT_VALUES_FILE, kind: 'helmValues', sensitive: false, entries: [] }, shapes: new Map() });

    const files = selection.environment === DEFAULT_VALUES_FILE ? valueFiles : [selection.environment, ...valueFiles];
    for (const file of files) {
      watchPaths.add(resolveFrom(project.dir, file));
      const source = await this.readValues(project, file, 'helmValuesFile', sources.length, diagnostics);
      if (source === undefined) {
        diagnostics.push({ severity: 'error', message: `values file not found: ${file}` });
      } else {
        sources.push(source);
      }
    }

    if (set.length > 0) {
      const parsed = parseSetValues(set);
      diagnostics.push(...parsed.diagnostics);
      sources.push(parsed.source);
    }

    const merged = applyReplaceMerge(sources, { tool: 'Helm', nullDeletes: true });
    return { layers: merged.layers, diagnostics: [...diagnostics, ...merged.diagnostics], watchPaths: [...watchPaths] };
  }

  /**
   * Reads one values file.
   * @param project The chart.
   * @param file File name or path relative to the chart folder (absolute paths are kept).
   * @param kind Layer kind.
   * @param index Position of the layer, which makes its id unique.
   * @param diagnostics Receives the parser's problems.
   * @returns The source, or undefined when the file does not exist.
   */
  private async readValues(project: ProjectInfo, file: string, kind: string, index: number, diagnostics: Diagnostic[]): Promise<ValuesSource | undefined> {
    const filePath = resolveFrom(project.dir, file);
    const text = await this.options.fs.readFile(filePath);
    if (text === undefined) {
      return undefined;
    }
    const label = path.relative(project.dir, filePath).replace(/\\/g, '/');
    const info: ValuesLayerInfo = { id: `${kind}:${index}`, label, kind, filePath };
    const { source, diagnostics: problems } = yamlValuesSource(info, text);
    diagnostics.push(...problems);
    return { ...source, layer: { ...source.layer, sensitive: isSecretPattern(label) } };
  }
}
