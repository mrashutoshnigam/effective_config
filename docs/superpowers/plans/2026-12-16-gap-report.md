# Gap Report Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** List configuration gaps of the shown project (issue #18).

**Architecture:** Pure gap rules in `src/engine/gaps.ts`. Providers may supply a template of declared keys. `PanelSession` builds every listed environment while the report is open, and `src/webview/gaps.ts` renders it.

**Tech Stack:** TypeScript, Vitest (jsdom for the webview), `@vscode/test-electron`.

**Spec:** `docs/superpowers/specs/2026-12-16-gap-report-design.md`

## Global Constraints

- Doc comments on every new type, function and test.
- The report holds key names, environment names and sources, never a value.
- Webview text goes through `textContent` (`el`), never HTML.

## Review Focus

- A key set only in the OS must not be reported missing (Task 2).
- A project with one environment has no "only in one environment" keys (Task 1).
- An unreadable environment must not make another one's keys look unique without a visible error (Task 3).
- Custom layers must count when checking the template (Task 2).
- No template and one environment: the report must say that nothing was compared (Task 4).

### Task 1: Gap rules

**Files:** Create `src/engine/gaps.ts`, `test/unit/gaps.test.ts`.

**Produces:** `ConfigTemplate { label, rule: 'missing' | 'blank', entries: LayerEntry[] }`, `Gap { kind: GapKind, key, environment?, label, location? }`, `templateGaps(template, entries): Gap[]`, `singleEnvironmentGaps(results: { environment; entries }[]): Gap[]`.

- [ ] Failing tests per gap type and edge case. Implement, commit.

### Task 2: Templates of the providers

**Files:** Create `src/sources/envExample.ts`, `test/unit/configTemplate.test.ts`. Modify `src/provider.ts`, the Python, Node, Laravel, Rails and .NET providers, `src/customLayers/customLayers.ts`.

**Produces:** `ConfigProvider.readTemplate?(project): Promise<ConfigTemplate | undefined>`; `readEnvExample(access: { fs, osEnv }, dir, delimiter?)`.

- [ ] Failing tests for each provider, the OS rule, the delimiter, bare keys and the custom layer wrapper. Implement, commit.

### Task 3: Session and protocol

**Files:** Modify `src/panel/messages.ts`, `viewModel.ts`, `session.ts`, `ConfigPanel.ts`. Test `test/unit/panelSession.test.ts`, `test/unit/messages.test.ts`.

**Produces:** message `{ type: 'gaps', open: boolean }`; `ViewState.gaps?: GapReport { template?, environments, rows: GapRow[] }`; `PanelSession.showGaps(open)`.

- [ ] Failing tests: all kinds, no values in the state, locations, watch paths, unreadable environment, exclusive with Compare. Implement, commit.

### Task 4: Webview, integration test and docs

**Files:** Create `src/webview/gaps.ts`, `test/webview/gaps.test.ts`, `test/integration/gaps.test.ts`. Modify `toolbar.ts`, `render.ts`, `styles.css`, `README.md`, `CHANGELOG.md`, `docs/ARCHITECTURE.md`.

- [ ] Failing tests, implement, run all suites, check in the Extension Development Host, commit.
