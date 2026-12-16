# Export and Refresh Settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the three settings of issue #16 and the flat JSON export.

**Architecture:** The format list and flat serializer live in `src/engine/export.ts`. `readSettings` validates the settings and collects warnings. `PanelSession` shows the warnings, and `ConfigPanel` applies the settings to the picker, the timer and the watchers.

**Tech Stack:** TypeScript, Vitest, `@vscode/test-electron`.

**Spec:** `docs/superpowers/specs/2026-12-16-export-refresh-settings-design.md`

## Global Constraints

- Doc comments on every new type, function and test.
- Warnings name the setting and never contain a configured value.
- Every setting is declared in `package.json` with a description and the default the code uses.
- Tests first; atomic commits with conventional prefixes.

## Review Focus

- A key named `__proto__` must survive the flat export (Task 1).
- The first picker entry must never be a reveal-all one (Task 1).
- `NaN`, fractions, negatives and numbers given as text are invalid delays (Task 2).
- One bad glob must not discard the good ones (Task 2).
- Setting warnings must also show when reading the configuration fails (Task 3).

### Task 1: Flat JSON export

**Files:** Modify `src/engine/export.ts`, `src/panel/actions.ts`, `src/panel/messages.ts`, `src/panel/session.ts`, `src/panel/ConfigPanel.ts`. Test `test/unit/export.test.ts`, `test/unit/actions.test.ts`, `test/unit/messages.test.ts`.

**Produces:** `EXPORT_FORMATS = ['json', 'flat', 'env']`, `ExportFormat`, `toFlatJson(entries, valueOf, style?): string`, `exportChoices(defaultFormat: ExportFormat): ExportChoice[]`.

- [ ] Failing tests: keys stay whole, ecosystem style applied, empty sections skipped, `__proto__` kept, masking and reveal-all, message guard accepts `flat`, each default comes first and masked with no choice lost.
- [ ] Implement, run `npm run test:unit`, commit.

### Task 2: Settings

**Files:** Modify `src/settings.ts`, `package.json`. Test `test/unit/settings.test.ts`.

**Produces:** `Settings.export.defaultFormat`, `Settings.refresh.debounceMs`, `Settings.watch.extraGlobs`, `Settings.diagnostics: Diagnostic[]`.

- [ ] Failing tests: values read, limits 0 and 10000 accepted, each invalid value gives its default and one warning, bad globs dropped singly, manifest defaults and limits match the code.
- [ ] Implement, run `npm run test:unit`, commit.

### Task 3: Panel wiring

**Files:** Modify `src/hostServices.ts`, `src/panel/session.ts`, `src/panel/ConfigPanel.ts`. Test `test/unit/panelSession.test.ts`. Create `test/integration/exportRefresh.test.ts`.

**Consumes:** Tasks 1 and 2. **Produces:** `currentSettings(scope?: vscode.Uri)`, `SessionDeps.settingsDiagnostics?(project): Diagnostic[]`.

- [ ] Failing tests: warnings join the provider's diagnostics and the error state; in the extension host, an extra glob refreshes the panel, the delay is honored, the picker's first entry exports the default format, and an invalid value shows a banner.
- [ ] Implement, run `npm run test:unit` and `npm run test:integration`, commit.

### Task 4: Docs

**Files:** Modify `README.md`, `CHANGELOG.md`.

- [ ] Document the format and the settings, including the cost of broad globs. Commit.
