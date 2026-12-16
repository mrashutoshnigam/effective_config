# Compare Environments Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Compare the shown selection with another one in the same panel (issue #17).

**Architecture:** A pure diff of two `MergedEntry[]` in `src/engine/diff.ts`. `PanelSession` keeps the compared selection, builds it with the same provider and puts masked rows in the view state. `src/webview/compare.ts` renders them.

**Tech Stack:** TypeScript, Vitest (jsdom for the webview), `@vscode/test-electron`.

**Spec:** `docs/superpowers/specs/2026-12-16-compare-environments-design.md`

## Global Constraints

- Doc comments on every new type, function and test.
- No raw value of a sensitive key in the view state of a comparison, revealed or not.
- Webview text goes through `textContent` (`el`), never HTML.

## Review Focus

- Keys differing only in case are the same key (Task 1).
- A secret revealed on the left must not show the right side's secret (Task 2).
- A failing right side must not blank the left side (Task 2).
- A project with one environment and no second profile has nothing to compare with (Task 3).
- All filters off must not read as "no differences" (Task 3).

### Task 1: Diff engine

**Files:** Create `src/engine/diff.ts`, `test/unit/diff.test.ts`. Modify `src/engine/merge.ts` (export `compareFullKeys`).

**Produces:** `DIFF_STATUSES`, `DiffStatus`, `DiffEntry { key, status, sensitive, left?, right? }`, `diffEntries(left, right): { entries: DiffEntry[]; unchanged: number }`.

- [ ] Failing tests: added, removed, changed, masked-equal, masked-different, case-insensitive keys, empty section against missing key, order. Implement, commit.

### Task 2: Session and protocol

**Files:** Modify `src/panel/messages.ts`, `src/panel/viewModel.ts`, `src/panel/session.ts`, `src/panel/ConfigPanel.ts`. Test `test/unit/panelSession.test.ts`, `test/unit/messages.test.ts`.

**Produces:** message `{ type: 'compare', target: { profile?: string | null; environment?: string } | null }`; `ViewState.comparison?: ComparisonState { profile?, environment, rows: DiffRow[], unchanged, failed }`; `PanelSession.compare(target)`.

- [ ] Failing tests: rows and counts, masking, reveal isolation, right-side failure, diagnostics named once, union of watch paths, locations resolve, project switch closes, `null` closes. Implement, commit.

### Task 3: Webview

**Files:** Create `src/webview/compare.ts`, `test/webview/compare.test.ts`. Modify `src/webview/toolbar.ts`, `render.ts`, `main.ts`, `dom.ts`, `styles.css`.

- [ ] Failing tests: toggle posts a default target and `null`, pickers post, filters and search, masked row text, source click, empty messages, disabled button. Implement, commit.

### Task 4: Integration test and docs

**Files:** Create `test/integration/compare.test.ts`. Modify `README.md`, `CHANGELOG.md`, `docs/ARCHITECTURE.md`.

- [ ] Compare `WebApp` environments in the extension host and assert both selections, the rows and the masking. Update docs, commit.
