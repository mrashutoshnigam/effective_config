import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { withCustomLayers } from '../customLayers/customLayers';
import { createProvider, projectTag } from '../ecosystem';
import { ECOSYSTEMS } from '../hostEcosystems';
import type { ExportFormat } from '../engine/export';
import { currentSettings, settingsSource } from '../hostServices';
import type { ProjectInfo } from '../provider';
import { maskPatternsFor, type Settings } from '../settings';
import { nodeFileSystem } from '../sources/fileSystem';
import { exportChoices } from './actions';
import { isWebviewMessage, type HostMessage, type ViewState, type WebviewMessage } from './messages';
import { PanelSession } from './session';
import { watchTargetKey, watchTargetsFor, type WatchTarget } from './watchTargets';

/** The view type of the configuration webview panel. */
const VIEW_TYPE = 'effectiveConfig';

/** Returns true when `dir` is an existing directory. */
function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/** Creates a random nonce for the webview content security policy. */
function createNonce(): string {
  return randomBytes(16).toString('hex');
}

/** An editor-tab webview showing the merged configuration of one project. */
export class ConfigPanel {
  private static readonly panels = new Map<string, ConfigPanel>();
  private static mostRecent: ConfigPanel | undefined;

  /** The most recently posted view state (undefined before the first render completes). */
  private latestState?: ViewState;

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly session: PanelSession;
  private disposed = false;
  private watchers: vscode.Disposable[] = [];
  private watchedKeys = new Set<string>();
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;

  private constructor(
    private readonly context: vscode.ExtensionContext,
    project: ProjectInfo,
    projects: ProjectInfo[],
  ) {
    this.session = new PanelSession(project, projects, {
      maskPatterns: (p) => maskPatternsFor(currentSettings(), p.kind),
      maskOptions: () => {
        const s = currentSettings();
        return { unmask: s.unmaskPatterns, shapes: s.maskValueShapes };
      },
      createProvider: (p) =>
        withCustomLayers(createProvider(ECOSYSTEMS, p), {
          fs: nodeFileSystem,
          setting: (project) => settingsSource(vscode.Uri.file(project.dir)).get<unknown>('layers.custom'),
          workspaceFolder: (project) => vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project.dir))?.uri.fsPath,
        }),
      tag: (p) => projectTag(ECOSYSTEMS, p),
      defaultEnvironments: () => {
        const s = currentSettings();
        return { global: s.defaultEnvironment, perProject: s.defaultEnvironmentByProject };
      },
      settingsDiagnostics: (p) => currentSettings(vscode.Uri.file(p.dir)).diagnostics,
    });
    const distUri = vscode.Uri.joinPath(context.extensionUri, 'dist');
    this.panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      ConfigPanel.titleFor(project),
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: false, localResourceRoots: [distUri] },
    );
    this.panel.iconPath = {
      light: vscode.Uri.joinPath(context.extensionUri, 'media', 'panel-light.svg'),
      dark: vscode.Uri.joinPath(context.extensionUri, 'media', 'panel-dark.svg'),
    };
    this.panel.webview.html = this.buildHtml(distUri);
    this.panel.webview.onDidReceiveMessage((message: unknown) => {
      if (!isWebviewMessage(message)) {
        return;
      }
      void this.handleMessage(message).catch((err: unknown) => {
        void vscode.window.showErrorMessage(`Effective Config: ${err instanceof Error ? err.message : String(err)}`);
      });
    }, undefined, this.disposables);
    this.panel.onDidChangeViewState((e) => {
      if (e.webviewPanel.active) {
        ConfigPanel.mostRecent = this;
      }
    }, undefined, this.disposables);
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('effectiveConfig')) {
        void this.render();
      }
    }, undefined, this.disposables);
    this.panel.onDidDispose(() => {
      this.clearWatchers();
      this.disposables.forEach((d) => d.dispose());
      this.disposables.length = 0;
      this.disposed = true;
      if (ConfigPanel.panels.get(this.session.project.id) === this) {
        ConfigPanel.panels.delete(this.session.project.id);
      }
      if (ConfigPanel.mostRecent === this) {
        ConfigPanel.mostRecent = undefined;
      }
    }, undefined, this.disposables);
  }

  /**
   * Test hook: runs a webview message through the most recent panel's handler.
   * @param message The message, as the webview would post it.
   * @returns Resolves after the resulting render and post completed.
   * @throws When no panel is open or the message is malformed.
   */
  static async sendMessage(message: WebviewMessage): Promise<void> {
    const target = ConfigPanel.mostRecent;
    if (!target) {
      throw new Error('No Effective Config panel is open');
    }
    if (!isWebviewMessage(message)) {
      throw new Error('Malformed webview message');
    }
    await target.handleMessage(message);
  }

  /** The most recently posted view state (undefined before the first render completes). */
  get lastState(): ViewState | undefined {
    return this.latestState;
  }

  /**
   * Shows the panel for a project, reusing and revealing an already open one.
   * @param context Extension context.
   * @param project Project to show.
   * @param projects All discovered projects (for the project switcher).
   * @returns The panel.
   */
  static show(context: vscode.ExtensionContext, project: ProjectInfo, projects: ProjectInfo[]): ConfigPanel {
    const existing = ConfigPanel.panels.get(project.id);
    if (existing) {
      existing.session.setProjects(projects);
      existing.panel.reveal(undefined, false);
      ConfigPanel.mostRecent = existing;
      void existing.render();
      return existing;
    }
    const created = new ConfigPanel(context, project, projects);
    ConfigPanel.panels.set(project.id, created);
    ConfigPanel.mostRecent = created;
    return created;
  }

  /** The view state of the most recently active panel, if any. */
  static get activeState(): ViewState | undefined {
    return ConfigPanel.mostRecent?.latestState;
  }

  /** Builds the panel title for a project. */
  private static titleFor(project: ProjectInfo): string {
    return `Effective Config: ${project.name}`;
  }

  /** Current settings as they apply to the shown project's folder. */
  private get settings(): Settings {
    return currentSettings(vscode.Uri.file(this.session.project.dir));
  }

  /** Builds the full HTML document of the webview. */
  private buildHtml(distUri: vscode.Uri): string {
    const webview = this.panel.webview;
    const nonce = createNonce();
    const script = webview.asWebviewUri(vscode.Uri.joinPath(distUri, 'webview.js'));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(distUri, 'webview.css'));
    const csp = `default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'`;
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}">
<title>Effective Config</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }

  /** Dispatches a message from the webview. */
  private async handleMessage(message: WebviewMessage): Promise<void> {
    switch (message.type) {
      case 'ready':
        await this.render();
        break;
      case 'select':
        await this.handleSelect(message);
        break;
      case 'reveal':
        this.session.setReveal(message.path, message.revealed);
        await this.render();
        break;
      case 'compare':
        this.session.compare(message.target);
        await this.render();
        break;
      case 'gaps':
        this.session.showGaps(message.open);
        await this.render();
        break;
      case 'openSource':
        await this.openSource(message.locationId);
        break;
      case 'copy':
        await this.copy(message.path, message.what);
        break;
      case 'exportMenu':
        await this.exportMenu();
        break;
      case 'export':
        await this.export(message.format, message.revealAll);
        break;
      case 'refresh':
        // Force the watchers to be rebuilt, e.g. when a watched folder did not exist before.
        this.watchedKeys = new Set();
        await this.render();
        break;
    }
  }

  /** Copies a value, key path or env var name to the clipboard; masked values are not copied. */
  private async copy(keyPath: string, what: 'value' | 'keyPath' | 'envVarName'): Promise<void> {
    const outcome = this.session.copy(keyPath, what);
    if (outcome.kind === 'masked') {
      void vscode.window.showInformationMessage('Reveal the value before copying');
    } else if (outcome.kind === 'text') {
      await vscode.env.clipboard.writeText(outcome.text);
    }
  }

  /** Lets the user pick an export format via a quick pick, then runs the export. */
  private async exportMenu(): Promise<void> {
    const picked = await vscode.window.showQuickPick(exportChoices(this.settings.export.defaultFormat), { placeHolder: 'Export merged configuration as...' });
    if (picked) {
      await this.export(picked.format, picked.revealAll);
    }
  }

  /** Exports the merged configuration into an untitled document; revealing secrets needs confirmation. */
  private async export(format: ExportFormat, revealAll: boolean): Promise<void> {
    if (revealAll) {
      const choice = await vscode.window.showWarningMessage('Export will include secret values in plain text.', { modal: true }, 'Export');
      if (choice !== 'Export') {
        return;
      }
    }
    const content = this.session.exportContent(format, revealAll);
    const doc = await vscode.workspace.openTextDocument({ content, language: format === 'env' ? 'properties' : 'json' });
    await vscode.window.showTextDocument(doc, { preview: false });
  }

  /** Disposes all file watchers and the pending debounce timer. */
  private clearWatchers(): void {
    this.watchers.forEach((w) => w.dispose());
    this.watchers = [];
    this.watchedKeys = new Set();
    if (this.refreshTimer !== undefined) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
  }

  /** Schedules a debounced re-render after a watched file changed. */
  private scheduleRefresh(): void {
    if (this.refreshTimer !== undefined) {
      clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      if (!this.disposed) {
        void this.render();
      }
    }, this.settings.refresh.debounceMs);
  }

  /**
   * Rebuilds the file watchers when the set of watch targets changed. Each file is watched from its nearest
   * existing ancestor folder, so files in not-yet-created folders (such as user secrets) are picked up later.
   */
  private syncWatchers(paths: string[]): void {
    const targets: WatchTarget[] = watchTargetsFor(paths, isDirectory);
    for (const pattern of new Set([...this.session.watchGlobs, ...this.settings.watch.extraGlobs])) {
      targets.push({ base: this.session.project.dir, pattern });
    }
    const next = new Set(targets.map(watchTargetKey));
    if (next.size === this.watchedKeys.size && [...next].every((k) => this.watchedKeys.has(k))) {
      return;
    }
    this.watchers.forEach((w) => w.dispose());
    this.watchers = [];
    for (const target of targets) {
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(target.base), target.pattern));
      watcher.onDidCreate(() => this.scheduleRefresh());
      watcher.onDidChange(() => this.scheduleRefresh());
      watcher.onDidDelete(() => this.scheduleRefresh());
      this.watchers.push(watcher);
    }
    this.watchedKeys = next;
  }

  /** Applies a selection change (project, profile, environment) and re-renders. */
  private async handleSelect(message: Extract<WebviewMessage, { type: 'select' }>): Promise<void> {
    const outcome = await this.session.select(message, (p) => {
      const other = ConfigPanel.panels.get(p.id);
      return other !== undefined && other !== this;
    });
    if (outcome.kind === 'redirect') {
      ConfigPanel.panels.get(outcome.project.id)?.panel.reveal(undefined, false);
    } else if (outcome.kind === 'applied' && outcome.projectChanged) {
      const target = this.session.project;
      if (ConfigPanel.panels.get(outcome.previous.id) === this) {
        ConfigPanel.panels.delete(outcome.previous.id);
      }
      ConfigPanel.panels.set(target.id, this);
      this.panel.title = ConfigPanel.titleFor(target);
    }
    await this.render();
  }

  /** Opens the source file of a location id at its line and column. */
  private async openSource(locationId: string): Promise<void> {
    const location = this.session.location(locationId);
    if (!location) {
      return;
    }
    const position = new vscode.Position(location.line, location.column);
    await vscode.window.showTextDocument(vscode.Uri.file(location.filePath), {
      selection: new vscode.Range(position, position),
      preview: false,
    });
  }

  /**
   * Computes the view state for the current selection and posts it to the webview.
   * Never throws: failures are reported as an error diagnostic with an empty tree.
   */
  async render(): Promise<void> {
    const { state, watchPaths, stale } = await this.session.render();
    if (this.disposed || stale) {
      return;
    }
    if (watchPaths) {
      this.syncWatchers(watchPaths);
    }
    this.latestState = state;
    const message: HostMessage = { type: 'state', state };
    await this.panel.webview.postMessage(message);
  }
}
