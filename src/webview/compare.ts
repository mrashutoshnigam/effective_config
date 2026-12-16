import { DIFF_STATUSES, type DiffStatus } from '../engine/diff';
import type { CompareTarget, ComparisonState, DiffRow, DiffSide, ViewState } from '../panel/messages';
import { button, el, makeSelect } from './dom';
import type { UiState } from './render';
import { chainText, MASK, sourceLabel, type Post } from './tree';

/** Button texts of the difference filters. */
const STATUS_LABELS: Record<DiffStatus, string> = { added: 'Added', removed: 'Removed', changed: 'Changed' };

/**
 * Picks what to compare with first: another environment, else another profile (a Kubernetes project has one
 * environment, and its containers are the profiles).
 * @param state View state.
 * @returns The target, or undefined when the project offers no other selection.
 */
function defaultTarget(state: ViewState): CompareTarget | undefined {
  const environment = state.environments.find((e) => e !== state.environment);
  if (environment !== undefined) {
    return { environment };
  }
  const profile = state.profiles.find((p) => p !== state.profile);
  return profile === undefined ? undefined : { profile };
}

/**
 * Builds the toolbar button that starts and ends a comparison.
 * @param state View state.
 * @param post Message poster.
 * @returns The button, disabled when there is nothing to compare with.
 */
export function compareButton(state: ViewState, post: Post): HTMLButtonElement {
  const active = state.comparison !== undefined;
  const target = active ? null : defaultTarget(state);
  const title = target === undefined ? 'Compare (this project has no other environment or profile)' : 'Compare with another environment';
  const b = button('Compare', 'compare', () => {
    if (target !== undefined) {
      post({ type: 'compare', target });
    }
  }, title);
  b.disabled = target === undefined;
  b.setAttribute('aria-pressed', String(active));
  return b;
}

/**
 * Builds the bar of a running comparison: the compared profile and environment, the filters and the count
 * of equal keys.
 * @param state View state.
 * @param comparison The comparison.
 * @param ui UI state; the hidden kinds are read and written.
 * @param post Message poster.
 * @param onFilter Called when a filter changed.
 * @returns The bar.
 */
export function renderCompareBar(state: ViewState, comparison: ComparisonState, ui: UiState, post: Post, onFilter: () => void): HTMLElement {
  const bar = el('div', 'compare-bar');
  bar.append(el('span', undefined, 'Compare with'));
  if (state.profiles.length > 0) {
    const profile = makeSelect(
      'compare-profile',
      'Compared launch profile',
      [['', '(none)'], ...state.profiles.map((x): [string, string] => [x, x])],
      comparison.profile ?? '',
    );
    profile.addEventListener('change', () => post({ type: 'compare', target: { profile: profile.value === '' ? null : profile.value } }));
    bar.append(profile);
  }
  const names = [...new Set([...state.environments, state.environment, comparison.environment])];
  const environment = makeSelect('compare-environment', 'Compared environment', names.map((x): [string, string] => [x, x]), comparison.environment);
  environment.addEventListener('change', () => post({ type: 'compare', target: { environment: environment.value } }));
  bar.append(environment);

  const hidden = (ui.hiddenDiff ??= new Set<DiffStatus>());
  for (const status of DIFF_STATUSES) {
    const count = comparison.rows.filter((r) => r.status === status).length;
    const filter = button(`${STATUS_LABELS[status]} ${count}`, `diff-${status}`, () => {
      if (!hidden.delete(status)) {
        hidden.add(status);
      }
      filter.setAttribute('aria-pressed', String(!hidden.has(status)));
      onFilter();
    });
    filter.title = `Show or hide ${status} keys`;
    filter.setAttribute('aria-pressed', String(!hidden.has(status)));
    bar.append(filter);
  }
  bar.append(el('span', 'unchanged', `${comparison.unchanged} unchanged`));
  return bar;
}

/**
 * Builds one side of a row: the value and its source.
 * @param side The side, or undefined when the key is not set there.
 * @param name `left` or `right`; keeps the two source buttons apart when focus is restored.
 * @param masked Whether the row is masked.
 * @param post Message poster.
 * @returns The cell.
 */
function sideCell(side: DiffSide | undefined, name: string, masked: boolean, post: Post): HTMLElement {
  const cell = el('span', 'side value');
  if (!side) {
    cell.append(el('span', 'masked', '(not set)'));
    return cell;
  }
  cell.append(masked ? el('span', 'masked', MASK) : el('span', 'text', chainText(side.value, false)));
  const source = sourceLabel(side.layerLabel, side.locationId, post, 'badge');
  if (side.locationId) {
    source.dataset.action = `openSource-${name}`;
  }
  cell.append(source);
  return cell;
}

/** Tells whether a row matches a lower-cased query by key path or by a visible value of either side. */
function matches(row: DiffRow, q: string): boolean {
  return row.path.toLowerCase().includes(q) || [row.left, row.right].some((s) => s?.value?.toLowerCase().includes(q) ?? false);
}

/**
 * Fills the body with the differences that pass the filters and the search.
 * @param body Container to fill; existing content is replaced.
 * @param comparison The comparison.
 * @param ui UI state.
 * @param post Message poster.
 */
export function renderDiff(body: HTMLElement, comparison: ComparisonState, ui: UiState, post: Post): void {
  body.replaceChildren();
  const q = ui.query.trim().toLowerCase();
  const rows = comparison.rows.filter((r) => !ui.hiddenDiff?.has(r.status) && matches(r, q));
  if (rows.length === 0) {
    const reason = comparison.failed
      ? 'The compared configuration could not be read.'
      : comparison.rows.length === 0 ? 'No differences.' : 'No matches.';
    body.append(el('div', 'empty', reason));
    return;
  }
  for (const r of rows) {
    const row = el('div', 'row diff');
    row.dataset.path = r.path;
    row.append(
      el('span', `status ${r.status}`, r.status),
      el('span', 'key', r.path),
      sideCell(r.left, 'left', r.masked, post),
      sideCell(r.right, 'right', r.masked, post),
    );
    body.append(row);
  }
}
