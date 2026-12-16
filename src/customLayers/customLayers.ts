import * as path from 'node:path';
import type { ConfigTemplate } from '../engine/gaps';
import { delimitedNameToKey } from '../engine/keys';
import type { Diagnostic, Layer, LayerEntry } from '../engine/types';
import type { ConfigProvider, LayerBuild, ProjectDescription, ProjectInfo, Selection } from '../provider';
import { parseDotenv } from '../sources/dotenv';
import { isSecretPattern } from '../sources/fileLayers';
import type { FileSystem } from '../sources/fileSystem';
import { parseJsonLayer } from '../sources/jsonLayer';
import { parseYamlLayer } from '../sources/yamlLayer';
import { parseProperties } from '../spring/properties';
import {
  appliesToProject,
  CUSTOM_LAYERS_SETTING,
  parseCustomLayerSettings,
  type CustomLayerFormat,
  type CustomLayerPriority,
  type CustomLayerSpec,
} from './settings';

/** What {@link withCustomLayers} needs from its host. */
export interface CustomLayerDeps {
  /** File system used for all reads. */
  fs: FileSystem;
  /**
   * Reads the raw `effectiveConfig.layers.custom` value that applies to a project.
   * @param project The project; the host reads the setting with the project folder as scope.
   */
  setting(project: ProjectInfo): unknown;
  /**
   * Finds the workspace folder holding a project.
   * @param project The project.
   * @returns The folder's absolute path, or undefined when the project is in none.
   */
  workspaceFolder(project: ProjectInfo): string | undefined;
}

/** A custom layer read from its file, waiting to be placed among the provider's layers. */
export interface CustomLayerPlacement {
  /** Index of the entry in the setting. */
  index: number;
  /** Label of the layer, used in diagnostics. */
  label: string;
  /** The layer. */
  layer: Layer;
  /** Where it goes. */
  priority: CustomLayerPriority;
}

/** Result of {@link placeCustomLayers}. */
export interface PlacedLayers {
  /** Provider and custom layers, lowest priority first. */
  layers: Layer[];
  /** An info for each custom layer whose anchor kind has no provider layer. */
  diagnostics: Diagnostic[];
}

/**
 * Converts a `.properties` name to a configuration key: `.` separates segments and `[n]` is an index
 * segment, so `servers[1].host` becomes `servers:1:host`.
 * @param name The property name.
 * @returns The key in `:` form.
 */
function propertyNameToKey(name: string): string {
  return name.replace(/\[(\d+)\]/g, '.$1').split('.').join(':');
}

/**
 * Parses a custom layer file into entries.
 * @param format The file format.
 * @param text The file contents.
 * @param filePath The file's absolute path, recorded in locations.
 * @param envVarSeparator Separator splitting dotenv names into key segments (`__` for .NET).
 * @returns Entries in `:` key form and the parser's diagnostics.
 */
function parseCustomFile(format: CustomLayerFormat, text: string, filePath: string, envVarSeparator: string): { entries: LayerEntry[]; diagnostics: Diagnostic[] } {
  switch (format) {
    case 'json':
      return parseJsonLayer(text, filePath);
    case 'yaml': {
      const parsed = parseYamlLayer(text, filePath);
      return { entries: parsed.entries, diagnostics: parsed.diagnostics };
    }
    case 'dotenv': {
      const parsed = parseDotenv(text, filePath);
      return {
        entries: parsed.entries.map((e) => ({ key: delimitedNameToKey(e.name, envVarSeparator), value: e.value, location: e.location })),
        diagnostics: parsed.diagnostics,
      };
    }
    case 'properties': {
      const parsed = parseProperties(text, filePath);
      return {
        entries: parsed.documents.flat().map((p) => ({ key: propertyNameToKey(p.name), value: p.value, location: p.location })),
        diagnostics: parsed.diagnostics,
      };
    }
  }
}

/**
 * Finds the slot of a custom layer in the provider's layers.
 * @param base The provider's layers, lowest priority first.
 * @param priority Where the custom layer goes.
 * @returns The slot (0 to `base.length`), or undefined when the anchor kind has no layer.
 */
function slotOf(base: readonly Layer[], priority: CustomLayerPriority): number | undefined {
  switch (priority.position) {
    case 'lowest':
      return 0;
    case 'highest':
      return base.length;
    case 'after': {
      const kind = priority.kind.toLowerCase();
      const last = base.map((l) => l.kind.toLowerCase()).lastIndexOf(kind);
      return last < 0 ? undefined : last + 1;
    }
    case 'before': {
      const kind = priority.kind.toLowerCase();
      const first = base.findIndex((l) => l.kind.toLowerCase() === kind);
      return first < 0 ? undefined : first;
    }
  }
}

/**
 * Places custom layers among the provider's layers. Anchors match provider layer kinds only,
 * case-insensitively; a missing anchor puts the layer on top with an info. Custom layers sharing a
 * slot keep their order in `custom`, the later one higher.
 * @param base The provider's layers, lowest priority first.
 * @param custom The custom layers in setting order.
 * @returns The combined layers and the placement notes.
 */
export function placeCustomLayers(base: readonly Layer[], custom: readonly CustomLayerPlacement[]): PlacedLayers {
  const diagnostics: Diagnostic[] = [];
  const bySlot = new Map<number, Layer[]>();
  for (const item of custom) {
    let slot = slotOf(base, item.priority);
    if (slot === undefined) {
      const { position, kind } = item.priority as { position: 'after' | 'before'; kind: string };
      diagnostics.push({
        severity: 'info',
        message: `${CUSTOM_LAYERS_SETTING}[${item.index}]: no '${kind}' layer to place ${item.label} ${position}; it is placed highest`,
      });
      slot = base.length;
    }
    bySlot.set(slot, [...(bySlot.get(slot) ?? []), item.layer]);
  }
  const layers: Layer[] = [];
  for (let slot = 0; slot <= base.length; slot++) {
    layers.push(...(bySlot.get(slot) ?? []));
    if (slot < base.length) {
      layers.push(base[slot]);
    }
  }
  return { layers, diagnostics };
}

/**
 * Tells whether a path lies inside a folder.
 * @param folder Absolute folder path.
 * @param filePath Absolute file path.
 * @returns True when the file is the folder or below it.
 */
function isInside(folder: string, filePath: string): boolean {
  const relative = path.relative(folder, filePath);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** Adds the layers of `effectiveConfig.layers.custom` to the layers of an inner provider. */
class CustomLayersProvider implements ConfigProvider {
  /**
   * @param inner The provider whose layers are extended.
   * @param deps Host services.
   */
  constructor(
    private readonly inner: ConfigProvider,
    private readonly deps: CustomLayerDeps,
  ) {}

  /** @inheritdoc */
  describe(project: ProjectInfo): Promise<ProjectDescription> {
    return this.inner.describe(project);
  }

  /** @inheritdoc */
  async readTemplate(project: ProjectInfo): Promise<ConfigTemplate | undefined> {
    return this.inner.readTemplate?.(project);
  }

  /** @inheritdoc */
  async buildLayers(project: ProjectInfo, selection: Selection): Promise<LayerBuild> {
    const build = await this.inner.buildLayers(project, selection);
    const settings = parseCustomLayerSettings(this.deps.setting(project));
    if (settings.specs.length === 0 && settings.diagnostics.length === 0) {
      return build;
    }
    const root = this.deps.workspaceFolder(project);
    const relativeDir = root === undefined ? undefined : path.relative(root, project.dir).replace(/\\/g, '/') || '.';
    const specs = settings.specs.filter((s) => s.projects === undefined || (relativeDir !== undefined && appliesToProject(s, relativeDir)));
    if (specs.length === 0 && settings.diagnostics.length === 0) {
      return build;
    }
    const { envVarSeparator } = await this.inner.describe(project);
    const diagnostics: Diagnostic[] = [...settings.diagnostics];
    const watchPaths: string[] = [];
    const placements: CustomLayerPlacement[] = [];
    for (const spec of specs) {
      const placement = await this.read(spec, project, selection, envVarSeparator, root, diagnostics, watchPaths);
      if (placement) {
        placements.push(placement);
      }
    }
    const placed = placeCustomLayers(build.layers, placements);
    return {
      layers: placed.layers,
      diagnostics: [...build.diagnostics, ...diagnostics, ...placed.diagnostics],
      watchPaths: [...build.watchPaths, ...watchPaths],
    };
  }

  /**
   * Reads the file of one entry.
   * @param spec The entry.
   * @param project The project; relative paths resolve from its folder.
   * @param selection The selection; its environment replaces `{env}`.
   * @param envVarSeparator Separator splitting dotenv names into key segments.
   * @param root The project's workspace folder, when known.
   * @param diagnostics Receives notes about the file and the parser's diagnostics.
   * @param watchPaths Receives the file path, whether or not it exists.
   * @returns The layer to place, or undefined when the file is missing.
   */
  private async read(
    spec: CustomLayerSpec,
    project: ProjectInfo,
    selection: Selection,
    envVarSeparator: string,
    root: string | undefined,
    diagnostics: Diagnostic[],
    watchPaths: string[],
  ): Promise<CustomLayerPlacement | undefined> {
    const resolved = spec.path.split('{env}').join(selection.environment);
    const filePath = path.isAbsolute(resolved) ? path.normalize(resolved) : path.join(project.dir, resolved);
    const label = path.relative(project.dir, filePath).replace(/\\/g, '/');
    const prefix = `${CUSTOM_LAYERS_SETTING}[${spec.index}]`;
    watchPaths.push(filePath);
    const text = await this.deps.fs.readFile(filePath);
    if (text === undefined) {
      diagnostics.push({ severity: 'info', message: `${prefix}: ${label} not found` });
      return undefined;
    }
    if (root !== undefined && !isInside(root, filePath)) {
      diagnostics.push({ severity: 'info', message: `${prefix}: ${label} is outside the workspace folder` });
    }
    const parsed = parseCustomFile(spec.format, text, filePath, envVarSeparator);
    diagnostics.push(...parsed.diagnostics);
    return {
      index: spec.index,
      label,
      priority: spec.priority,
      layer: {
        id: `custom:${spec.index}`,
        label,
        kind: spec.kind,
        sensitive: spec.sensitive ?? isSecretPattern(spec.path),
        filePath,
        entries: parsed.entries,
      },
    };
  }
}

/**
 * Wraps a provider so its layers include the files of `effectiveConfig.layers.custom` that apply to
 * the project. Works for every ecosystem: custom layers merge key by key like any other layer.
 * @param inner The ecosystem's provider.
 * @param deps Host services.
 * @returns A provider with the same description and the extended layers.
 */
export function withCustomLayers(inner: ConfigProvider, deps: CustomLayerDeps): ConfigProvider {
  return new CustomLayersProvider(inner, deps);
}
