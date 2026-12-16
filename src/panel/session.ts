import { diffEntries } from '../engine/diff';
import { singleEnvironmentGaps, templateGaps } from '../engine/gaps';
import { normalizeKey } from '../engine/keys';
import type { ExportFormat } from '../engine/export';
import type { MaskOptions } from '../engine/mask';
import { mergeLayers } from '../engine/merge';
import { buildTree } from '../engine/tree';
import type { Diagnostic, MergedEntry, SourceLocation } from '../engine/types';
import type { ConfigProvider, LayerBuild, ProjectDescription, ProjectInfo, Selection } from '../provider';
import { applyDefaultEnvironment } from '../discovery';
import { markSecretFiles } from '../sources/secretFiles';
import { copyText, exportText } from './actions';
import type { CompareTarget, ViewNode, ViewState } from './messages';
import { nextSelection, type SelectMessage } from './selection';
import { RevealState, toDiffRows, toGapRows, toViewModel } from './viewModel';

/** What a {@link PanelSession} needs from its host; both are read on every use so setting changes apply immediately. */
export interface SessionDeps {
  /** Builds the provider for a project. */
  createProvider(project: ProjectInfo): ConfigProvider;
  /** Current mask patterns for a project: the global ones plus those of its ecosystem. */
  maskPatterns(project: ProjectInfo): string[];
  /** Current allowlist and value shapes; none when omitted. */
  maskOptions?(): MaskOptions;
  /** Picker tag of a project, e.g. `[.NET]`; defaults to `[kind]`. */
  tag?(project: ProjectInfo): string;
  /** Configured default environments (global and per project name); none when omitted. */
  defaultEnvironments?(): { global: string; perProject: Record<string, string> };
  /** Warnings about invalid settings, shown after the provider's diagnostics; none when omitted. */
  settingsDiagnostics?(project: ProjectInfo): Diagnostic[];
}

/** Result of {@link PanelSession.render}. */
export interface RenderResult {
  /** The view state to post (an error state when reading failed). */
  state: ViewState;
  /** Paths whose changes should trigger a re-render; undefined when reading failed. */
  watchPaths?: string[];
  /** True when a newer render started meanwhile; the caller must discard this result. */
  stale: boolean;
}

/** Result of {@link PanelSession.copy}. */
export type CopyOutcome = { kind: 'unknown' } | { kind: 'masked' } | { kind: 'text'; text: string };

/** Result of {@link PanelSession.select}. */
export type SelectOutcome =
  | { kind: 'applied'; projectChanged: boolean; previous: ProjectInfo }
  | { kind: 'failed' }
  | { kind: 'redirect'; project: ProjectInfo };

/** What an open comparison or gap report adds to a render. */
interface ExtraView {
  /** The comparison or the report. */
  state: Pick<ViewState, 'comparison' | 'gaps'>;
  /** Problems met while reading the other environments. */
  diagnostics: Diagnostic[];
  /** Watch paths of the other environments. */
  watchPaths: string[];
}

/** Extracts the message of anything thrown. */
function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Builds an empty root node used when configuration could not be read. */
function emptyRoot(): ViewNode {
  return { segment: '', path: '', masked: false, revealed: false, sensitive: false, overridden: [], isArray: false, flags: [], children: [] };
}

/**
 * The state and behaviour behind one configuration panel: the shown project, the user's selection,
 * reveals, and the pipeline that turns provider layers into a masked view state. It has no
 * dependency on VS Code, so every behaviour can be tested through this interface.
 */
export class PanelSession {
  private reveals = new RevealState();
  private selectionReady = false;
  private selection: Selection = { environment: 'Development' };
  private comparison?: Selection;
  private gapsOpen = false;
  private description?: ProjectDescription;
  private entries: MergedEntry[] = [];
  private locations = new Map<string, SourceLocation>();
  private renderCounter = 0;
  private selectCounter = 0;

  /**
   * @param current The project shown first.
   * @param all All discovered projects, for the project switcher.
   * @param deps Host services.
   */
  constructor(
    private current: ProjectInfo,
    private all: ProjectInfo[],
    private readonly deps: SessionDeps,
  ) {}

  /** The project currently shown. */
  get project(): ProjectInfo {
    return this.current;
  }

  /** Replaces the project list offered by the switcher. */
  setProjects(projects: ProjectInfo[]): void {
    this.all = projects;
  }

  /** Glob patterns, relative to the project directory, of extra files to watch (from the latest render). */
  get watchGlobs(): string[] {
    return this.description?.watchGlobs ?? [];
  }

  /** Describes a project and applies the configured default environment to its default selection. */
  private async describeProject(provider: ConfigProvider, project: ProjectInfo): Promise<ProjectDescription> {
    const description = await provider.describe(project);
    const configured = this.deps.defaultEnvironments?.();
    return configured ? applyDefaultEnvironment(description, project, configured.global, configured.perProject) : description;
  }

  /** Reads the sources for the current selection and produces the view state. Never throws. */
  async render(): Promise<RenderResult> {
    const token = ++this.renderCounter;
    // A select() may switch projects while this render awaits; the mask patterns must match the layers.
    const project = this.current;
    const projects = this.all.map((p) => ({ id: p.id, name: p.name, kind: p.kind, tag: this.tagOf(p) }));
    const settingsDiagnostics = this.deps.settingsDiagnostics?.(project) ?? [];
    let state: ViewState;
    let locations = new Map<string, SourceLocation>();
    let entries: MergedEntry[] = [];
    let watchPaths: string[] | undefined;
    const { comparison: target, gapsOpen } = this;
    try {
      const provider = this.deps.createProvider(project);
      const description = await this.describeProject(provider, project);
      this.description = description;
      if (!this.selectionReady) {
        this.selection = { ...description.defaultSelection };
        this.selectionReady = true;
      }
      const build = await provider.buildLayers(project, this.selection);
      watchPaths = build.watchPaths;
      entries = this.merge(build, project);
      const root = toViewModel(buildTree(entries), this.reveals.current(entries), locations, `r${token}`);
      let extra: ExtraView | undefined;
      if (target) {
        extra = await this.compareWith(target, provider, project, entries, build, locations, `r${token}d`);
      } else if (gapsOpen) {
        extra = await this.reportGaps(provider, project, description.environments, entries, build, locations, `r${token}g`);
      }
      if (extra) {
        watchPaths = [...new Set([...watchPaths, ...extra.watchPaths])];
      }
      state = {
        projects,
        projectId: project.id,
        profiles: description.profiles,
        profile: this.selection.profile,
        environments: description.environments,
        environment: this.selection.environment,
        root,
        diagnostics: [...build.diagnostics, ...(extra?.diagnostics ?? []), ...settingsDiagnostics],
        label: description.mergeLabel,
        ...extra?.state,
      };
    } catch (err) {
      locations = new Map();
      entries = [];
      watchPaths = undefined;
      const diagnostic: Diagnostic = {
        severity: 'error',
        message: `Failed to read configuration: ${errorText(err)}`,
      };
      state = {
        projects,
        projectId: project.id,
        profiles: [],
        profile: this.selection.profile,
        environments: [this.selection.environment],
        environment: this.selection.environment,
        root: emptyRoot(),
        diagnostics: [diagnostic, ...settingsDiagnostics],
        label: this.description?.mergeLabel ?? '',
      };
    }
    const stale = token !== this.renderCounter;
    if (!stale) {
      this.locations = locations;
      this.entries = entries;
    }
    return { state, watchPaths, stale };
  }

  /**
   * Reads the compared selection and diffs it against the shown one. Never throws: a side that cannot be
   * read is reported, so the shown selection stays usable.
   * @param target The compared selection.
   * @param provider Provider of the project.
   * @param project The shown project.
   * @param entries Merged entries of the shown selection.
   * @param shown Layers of the shown selection; its diagnostics are not repeated.
   * @param locations Output map for the source locations of the rows.
   * @param idPrefix Prefix of the location ids.
   */
  private async compareWith(
    target: Selection,
    provider: ConfigProvider,
    project: ProjectInfo,
    entries: MergedEntry[],
    shown: LayerBuild,
    locations: Map<string, SourceLocation>,
    idPrefix: string,
  ): Promise<ExtraView> {
    const name = target.profile === undefined ? target.environment : `${target.profile} / ${target.environment}`;
    const named = (d: Diagnostic): Diagnostic => ({ ...d, message: `${name}: ${d.message}` });
    const selection = { profile: target.profile, environment: target.environment };
    try {
      const build = await provider.buildLayers(project, target);
      const { entries: differing, unchanged } = diffEntries(entries, this.merge(build, project));
      const known = new Set(shown.diagnostics.map((d) => JSON.stringify(d)));
      return {
        state: { comparison: { ...selection, rows: toDiffRows(differing, locations, idPrefix), unchanged, failed: false } },
        diagnostics: build.diagnostics.filter((d) => !known.has(JSON.stringify(d))).map(named),
        watchPaths: build.watchPaths,
      };
    } catch (err) {
      return {
        state: { comparison: { ...selection, rows: [], unchanged: 0, failed: true } },
        diagnostics: [named({ severity: 'error', message: `Failed to read configuration: ${errorText(err)}` })],
        watchPaths: [],
      };
    }
  }

  /**
   * Looks for gaps: declared keys the shown selection lacks, and keys only one environment has. Never throws:
   * an environment or a template that cannot be read is reported and left out.
   * @param provider Provider of the project.
   * @param project The shown project.
   * @param environments The environments to compare, each with the shown profile.
   * @param entries Merged entries of the shown selection.
   * @param shown Layers of the shown selection; its diagnostics are not repeated.
   * @param locations Output map for the source locations of the rows.
   * @param idPrefix Prefix of the location ids.
   */
  private async reportGaps(
    provider: ConfigProvider,
    project: ProjectInfo,
    environments: string[],
    entries: MergedEntry[],
    shown: LayerBuild,
    locations: Map<string, SourceLocation>,
    idPrefix: string,
  ): Promise<ExtraView> {
    const diagnostics: Diagnostic[] = [];
    const watchPaths: string[] = [];
    const { profile } = this.selection;
    const results = await Promise.all(environments.map(async (environment) => {
      try {
        const build = await provider.buildLayers(project, { profile, environment });
        watchPaths.push(...build.watchPaths);
        return { environment, entries: this.merge(build, project), diagnostics: build.diagnostics };
      } catch (err) {
        diagnostics.push({ severity: 'error', message: `${environment}: Failed to read configuration: ${errorText(err)}` });
        return undefined;
      }
    }));
    const read = results.filter((r) => r !== undefined);
    // A file read by several environments repeats its diagnostics, so each is listed once with all their names.
    const known = new Set(shown.diagnostics.map((d) => JSON.stringify(d)));
    const named = new Map<string, { diagnostic: Diagnostic; names: string[] }>();
    for (const { environment, diagnostics: found } of read) {
      for (const diagnostic of found) {
        const id = JSON.stringify(diagnostic);
        const entry = named.get(id) ?? { diagnostic, names: [] };
        if (!known.has(id) && !entry.names.includes(environment)) {
          entry.names.push(environment);
          named.set(id, entry);
        }
      }
    }
    diagnostics.push(...[...named.values()].map(({ diagnostic, names }) => ({ ...diagnostic, message: `${names.join(', ')}: ${diagnostic.message}` })));
    const template = await provider.readTemplate?.(project).catch((err: unknown) => {
      diagnostics.push({ severity: 'error', message: `Failed to read the declared keys: ${errorText(err)}` });
      return undefined;
    });
    diagnostics.push(...(template?.diagnostics ?? []));
    const gaps = [...(template ? templateGaps(template, entries) : []), ...singleEnvironmentGaps(read)];
    return {
      state: { gaps: { template: template?.label, environments: read.map((r) => r.environment), rows: toGapRows(gaps, locations, idPrefix) } },
      diagnostics,
      watchPaths,
    };
  }

  /** Merges the layers of a build with the mask rules of a project, including the one for secret-named files. */
  private merge(build: LayerBuild, project: ProjectInfo): MergedEntry[] {
    return mergeLayers(markSecretFiles(build.layers, project.dir), this.deps.maskPatterns(project), this.deps.maskOptions?.());
  }

  /**
   * Starts, changes or ends the comparison; the next render applies it. Starting one closes the gap report.
   * @param target What to change in the compared selection, which starts as the shown one; `null` ends it.
   */
  compare(target: CompareTarget | null): void {
    this.comparison = target === null ? undefined : nextSelection(this.comparison ?? this.selection, { type: 'select', ...target }, this.description);
    if (target !== null) {
      this.gapsOpen = false;
    }
  }

  /**
   * Opens or closes the gap report; the next render applies it. Opening it ends a comparison.
   * @param open True to open the report.
   */
  showGaps(open: boolean): void {
    this.gapsOpen = open;
    if (open) {
      this.comparison = undefined;
    }
  }

  /**
   * Applies a selection message. State is committed only on success.
   * @param message The select message from the webview.
   * @param isOpenElsewhere Tells whether another panel already shows a project.
   * @returns `redirect` when the requested project is open in another panel (nothing changes),
   * `failed` when the target could not be described or a newer select started meanwhile (nothing
   * changes), else `applied` with the project it replaced.
   */
  async select(message: SelectMessage, isOpenElsewhere: (project: ProjectInfo) => boolean): Promise<SelectOutcome> {
    const token = ++this.selectCounter;
    try {
      let target = this.current;
      if (message.projectId !== undefined && message.projectId !== this.current.id) {
        const requested = this.all.find((p) => p.id === message.projectId);
        if (requested) {
          if (isOpenElsewhere(requested)) {
            return { kind: 'redirect', project: requested };
          }
          target = requested;
        }
      }
      const projectChanged = target !== this.current;
      const needsDescription = projectChanged || (message.profile !== undefined && message.profile !== null);
      const description = needsDescription ? await this.describeProject(this.deps.createProvider(target), target) : undefined;
      if (token !== this.selectCounter) {
        return { kind: 'failed' };
      }
      const selection = nextSelection(this.selection, message, description, projectChanged);
      const previous = this.current;
      if (projectChanged) {
        this.current = target;
        this.reveals = new RevealState();
        this.comparison = undefined;
      }
      if (description) {
        this.description = description;
      }
      this.selection = selection;
      this.selectionReady = true;
      return { kind: 'applied', projectChanged, previous };
    } catch {
      return { kind: 'failed' };
    }
  }

  /**
   * Reveals or hides one value. Revealing an unknown key does nothing.
   * @param keyPath Key path of the value.
   * @param revealed True to reveal, false to hide.
   */
  setReveal(keyPath: string, revealed: boolean): void {
    if (!revealed) {
      this.reveals.hide(keyPath);
      return;
    }
    const norm = normalizeKey(keyPath);
    const entry = this.entries.find((e) => normalizeKey(e.key) === norm);
    if (entry) {
      this.reveals.reveal(keyPath, entry.winner.layerId);
    }
  }

  /**
   * Resolves what to copy for a key.
   * @param keyPath Key path (case-insensitive); section rows are allowed.
   * @param what Which representation to copy.
   * @returns `unknown` for a key the tree does not contain, `masked` for a sensitive value that is
   * not revealed, else the text.
   */
  copy(keyPath: string, what: 'value' | 'keyPath' | 'envVarName'): CopyOutcome {
    const norm = normalizeKey(keyPath);
    const known = this.entries.some((e) => {
      const key = normalizeKey(e.key);
      return key === norm || key.startsWith(`${norm}:`);
    });
    if (!known) {
      return { kind: 'unknown' };
    }
    const text = copyText(this.entries, keyPath, what, this.reveals.current(this.entries), this.description?.envVarSeparator, this.description?.keyStyle);
    return text === undefined ? { kind: 'masked' } : { kind: 'text', text };
  }

  /**
   * Renders the merged configuration for export.
   * @param format Format to export in.
   * @param revealAll True to include sensitive values in plain text (the caller must have confirmed).
   */
  exportContent(format: ExportFormat, revealAll: boolean): string {
    return exportText(this.entries, format, revealAll, this.description?.envVarSeparator, this.description?.keyStyle);
  }

  /** Resolves a location id handed out by the latest committed render. */
  location(id: string): SourceLocation | undefined {
    return this.locations.get(id);
  }

  /** Picker tag of a project, from the host when it provides one. */
  private tagOf(project: ProjectInfo): string {
    return this.deps.tag?.(project) ?? `[${project.kind}]`;
  }
}
