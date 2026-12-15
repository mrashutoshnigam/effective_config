import * as path from 'node:path';
import type { ProjectInfo } from '../provider';
import { isIgnoredBelowRoot } from '../discovery';

/** Kind of a Helm chart project. */
export const HELM_KIND = 'helm';

/** File marking a Helm chart. Helm requires this exact name. */
export const CHART_FILE = 'Chart.yaml';

/** The chart's own default values, the lowest layer. Helm loads only this exact name. */
export const DEFAULT_VALUES_FILE = 'values.yaml';

/** Folder names under which charts are not projects (compared case-insensitively). */
export const IGNORED_FOLDERS: readonly string[] = ['node_modules', '.git'];

/** Workspace glob matching every chart file. */
export const HELM_MARKER_GLOB = `**/${CHART_FILE}`;

/** Workspace glob excluding {@link IGNORED_FOLDERS}. */
export const HELM_EXCLUDE_GLOB = `**/{${IGNORED_FOLDERS.join(',')}}/**`;

/** Name of a values overlay offered in the dropdown: `values-<name>.yaml` or `values.<name>.yml`. */
const OVERLAY_NAME = /^values[-.].+\.ya?ml$/i;

/**
 * Tells whether a path lies inside an ignored folder.
 * @param dir Directory to check.
 * @param ignored Ignored folder names.
 * @param roots Workspace folders; only segments below them count (the whole path when empty).
 * @returns True when one of its segments is in the ignored list.
 */
function isIgnored(dir: string, ignored: readonly string[], roots: readonly string[]): boolean {
  return isIgnoredBelowRoot(dir, roots, ignored);
}

/**
 * Finds Helm chart projects: one per folder holding `Chart.yaml`, outside {@link IGNORED_FOLDERS}.
 * Vendored subcharts under `charts/` are projects of their own.
 * @param markerPaths Absolute paths of the `Chart.yaml` files found in the workspace.
 * @param ignored Folder names to skip; defaults to the ecosystem's own list.
 * @param roots Absolute workspace folders; ignored names are matched only below them.
 * @returns Projects of {@link HELM_KIND}, identified by their `Chart.yaml`, named after the folder, sorted by name.
 */
export function findHelmProjects(markerPaths: string[], ignored: readonly string[] = IGNORED_FOLDERS, roots: readonly string[] = []): ProjectInfo[] {
  return markerPaths
    .filter((marker) => path.basename(marker) === CHART_FILE && !isIgnored(path.dirname(marker), ignored, roots))
    .map((projectFile): ProjectInfo => {
      const dir = path.dirname(projectFile);
      return { id: projectFile, name: path.basename(dir), dir, projectFile, kind: HELM_KIND };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Lists the values overlays of a chart folder, which the environment dropdown offers as `-f` files.
 * @param fileNames Entry names of the chart folder.
 * @returns The `values-*.yaml` / `values.*.yml` files other than `values.yaml`, sorted by name.
 */
export function listValuesFiles(fileNames: string[]): string[] {
  return fileNames.filter((name) => name !== DEFAULT_VALUES_FILE && OVERLAY_NAME.test(name)).sort((a, b) => a.localeCompare(b));
}

/**
 * Tells whether a file belongs to a Helm chart.
 * @param fileName File name without directory.
 * @returns True for `Chart.yaml`, `values.yaml` and values overlays.
 */
export function ownsHelmFileName(fileName: string): boolean {
  return fileName === CHART_FILE || fileName === DEFAULT_VALUES_FILE || OVERLAY_NAME.test(fileName);
}
