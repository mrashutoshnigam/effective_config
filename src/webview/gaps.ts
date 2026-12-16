import type { GapKind } from '../engine/gaps';
import type { GapReport, ViewState } from '../panel/messages';
import { button, el } from './dom';
import { sourceLabel, type Post } from './tree';

/** Builds the heading of each group from the shown environment, in display order. */
const HEADINGS: [GapKind, (environment: string) => string][] = [
  ['missing', (environment) => `Missing: declared but not set in ${environment}`],
  ['blank', (environment) => `Still blank in ${environment}`],
  ['single', () => 'Only in one environment'],
];

/**
 * Builds the toolbar button that opens and closes the gap report.
 * @param state View state.
 * @param post Message poster.
 * @returns The button.
 */
export function gapsButton(state: ViewState, post: Post): HTMLButtonElement {
  const open = state.gaps !== undefined;
  const b = button('Gaps', 'gaps', () => post({ type: 'gaps', open: !open }), 'Gaps: keys an environment probably lacks');
  b.setAttribute('aria-pressed', String(open));
  return b;
}

/** Says what the report looked at, so that "no gaps" is not mistaken for "nothing was checked". */
function checkedText({ template, environments }: GapReport, environment: string): string {
  return [
    template === undefined ? 'No file declares expected keys.' : `Checked ${environment} against ${template}.`,
    environments.length < 2 ? 'Fewer than two environments could be compared.' : `Compared the environments ${environments.join(', ')}.`,
  ].join(' ');
}

/**
 * Fills the body with the gap report, filtered by the search text on key paths.
 * @param body Container to fill; existing content is replaced.
 * @param report The report.
 * @param environment The shown environment.
 * @param query Search text.
 * @param post Message poster.
 */
export function renderGaps(body: HTMLElement, report: GapReport, environment: string, query: string, post: Post): void {
  body.replaceChildren(el('div', 'gaps-checked', checkedText(report, environment)));
  const q = query.trim().toLowerCase();
  const rows = report.rows.filter((r) => r.path.toLowerCase().includes(q));
  if (rows.length === 0) {
    body.append(el('div', 'empty', report.rows.length === 0 ? 'No gaps found.' : 'No matches.'));
    return;
  }
  for (const [kind, heading] of HEADINGS) {
    const group = rows.filter((r) => r.kind === kind);
    if (group.length > 0) {
      body.append(el('h2', undefined, `${heading(environment)} (${group.length})`));
    }
    for (const r of group) {
      const row = el('div', 'row gap');
      row.dataset.path = r.path;
      row.append(el('span', 'key', r.path));
      if (r.environment !== undefined) {
        row.append(el('span', undefined, r.environment));
      }
      row.append(sourceLabel(r.layerLabel, r.locationId, post, 'badge'));
      body.append(row);
    }
  }
}
