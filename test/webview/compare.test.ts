// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { ComparisonState, DiffRow, ViewState, WebviewMessage } from '../../src/panel/messages';
import { render, type UiState } from '../../src/webview/render';

/** One row of each kind, plus a masked one. */
const ROWS: DiffRow[] = [
  { path: 'Db:Host', status: 'changed', masked: false, left: { value: 'localhost', layerLabel: 'dev.json', locationId: 'L1' }, right: { value: 'prod-db', layerLabel: 'prod.json', locationId: 'R1' } },
  { path: 'Db:Password', status: 'changed', masked: true, left: { value: null, layerLabel: 'User Secrets' }, right: { value: null, layerLabel: 'prod.json' } },
  { path: 'Empty', status: 'added', masked: false, right: { value: null, layerLabel: 'prod.json' } },
  { path: 'OnlyDev', status: 'removed', masked: false, left: { value: 'd', layerLabel: 'dev.json' } },
];

/** Builds a comparison with Production. */
function comparison(extra: Partial<ComparisonState> = {}): ComparisonState {
  return { profile: 'web', environment: 'Production', rows: ROWS, unchanged: 7, failed: false, ...extra };
}

/** Builds a view state; comparing is off unless `extra` turns it on. */
function makeState(extra: Partial<ViewState> = {}): ViewState {
  return {
    projects: [{ id: 'p', name: 'Api', kind: 'dotnet', tag: '[.NET]' }],
    projectId: 'p',
    profiles: ['web', 'cli'],
    profile: 'web',
    environments: ['Development', 'Production'],
    environment: 'Development',
    root: { segment: '', path: '', masked: false, revealed: false, sensitive: false, overridden: [], isArray: false, flags: [], children: [] },
    diagnostics: [],
    label: 'label',
    ...extra,
  };
}

/** Renders a state into a fresh container. */
function setup(state: ViewState, ui: UiState = { mode: 'tree', query: '', expanded: new Set() }) {
  const el = document.createElement('div');
  document.body.replaceChildren(el);
  const post = vi.fn<(m: WebviewMessage) => void>();
  const changed = vi.fn();
  render(el, state, ui, post, changed);
  return { el, ui, post, changed };
}

/** Finds a control by selector; fails the test when it is missing. */
function get<T extends HTMLElement = HTMLElement>(el: HTMLElement, selector: string): T {
  const found = el.querySelector<T>(selector);
  expect(found, selector).not.toBeNull();
  return found!;
}

/** Lists the key paths of the shown rows. */
function paths(el: HTMLElement): (string | undefined)[] {
  return [...el.querySelectorAll<HTMLElement>('.body [data-path]')].map((r) => r.dataset.path);
}

describe('Compare button', () => {
  /** Validates that comparing starts with the first other environment. */
  it('posts the first other environment as the default target', () => {
    const { el, post } = setup(makeState());
    expect(get(el, '[data-action=compare]').getAttribute('aria-pressed')).toBe('false');
    get(el, '[data-action=compare]').click();
    expect(post).toHaveBeenCalledWith({ type: 'compare', target: { environment: 'Production' } });
  });

  /** Validates that with one environment another profile is compared, as for Kubernetes containers. */
  it('falls back to another profile when there is one environment', () => {
    const { el, post } = setup(makeState({ environments: ['Development'] }));
    get(el, '[data-action=compare]').click();
    expect(post).toHaveBeenCalledWith({ type: 'compare', target: { profile: 'cli' } });
  });

  /** Validates that the button is disabled, with a reason, when there is nothing to compare with. */
  it('is disabled when there is no other selection', () => {
    const { el } = setup(makeState({ environments: ['Development'], profiles: ['web'] }));
    const b = get<HTMLButtonElement>(el, '[data-action=compare]');
    expect(b.disabled).toBe(true);
    expect(b.title).toContain('no other');
  });

  /** Validates that the button ends a running comparison, also when the two sides are the only choices left. */
  it('posts null while comparing', () => {
    const { el, post } = setup(makeState({ environments: ['Development'], profiles: ['web'], comparison: comparison() }));
    expect(get(el, '[data-action=compare]').getAttribute('aria-pressed')).toBe('true');
    get(el, '[data-action=compare]').click();
    expect(post).toHaveBeenCalledWith({ type: 'compare', target: null });
  });
});

describe('comparison view', () => {
  /** Validates that the pickers of the compared side show its selection and post changes. */
  it('offers its own profile and environment pickers', () => {
    const { el, post } = setup(makeState({ comparison: comparison() }));
    const profile = get<HTMLSelectElement>(el, '[data-role=compare-profile]');
    const environment = get<HTMLSelectElement>(el, '[data-role=compare-environment]');
    expect([profile.value, environment.value]).toEqual(['web', 'Production']);
    environment.value = 'Development';
    environment.dispatchEvent(new Event('change'));
    expect(post).toHaveBeenLastCalledWith({ type: 'compare', target: { environment: 'Development' } });
    profile.value = '';
    profile.dispatchEvent(new Event('change'));
    expect(post).toHaveBeenLastCalledWith({ type: 'compare', target: { profile: null } });
  });

  /** Validates a compared environment that is not listed (a custom name): the picker still shows it. */
  it('shows a compared environment that is not in the list', () => {
    const { el } = setup(makeState({ comparison: comparison({ environment: 'QA' }) }));
    expect(get<HTMLSelectElement>(el, '[data-role=compare-environment]').value).toBe('QA');
  });

  /** Validates the row text: both values and sources, with a missing side and an empty section spelled out. */
  it('shows both values and sources of every difference', () => {
    const { el } = setup(makeState({ comparison: comparison() }));
    expect(paths(el)).toEqual(['Db:Host', 'Db:Password', 'Empty', 'OnlyDev']);
    const sides = (path: string): (string | null)[] => [...get(el, `[data-path="${path}"]`).querySelectorAll('.side')].map((s) => s.textContent);
    expect(sides('Db:Host')).toEqual(['localhostdev.json', 'prod-dbprod.json']);
    expect(sides('Empty')).toEqual(['(not set)', '(empty section)prod.json']);
    expect(sides('OnlyDev')).toEqual(['ddev.json', '(not set)']);
    expect(get(el, '[data-path="Db:Host"] .status').textContent).toBe('changed');
  });

  /** Validates that a masked row shows dots on both sides and offers no reveal. */
  it('masks both sides of a secret without a reveal button', () => {
    const { el } = setup(makeState({ comparison: comparison() }));
    const row = get(el, '[data-path="Db:Password"]');
    expect(row.querySelectorAll('.masked')).toHaveLength(2);
    expect(row.querySelector('[data-action=reveal]')).toBeNull();
  });

  /** Validates click-through: each side opens its own source. */
  it('opens the source of either side', () => {
    const { el, post } = setup(makeState({ comparison: comparison() }));
    const buttons = get(el, '[data-path="Db:Host"]').querySelectorAll<HTMLElement>('[data-action^=openSource]');
    buttons[0].click();
    buttons[1].click();
    expect(post.mock.calls.map(([m]) => m)).toEqual([{ type: 'openSource', locationId: 'L1' }, { type: 'openSource', locationId: 'R1' }]);
  });

  /** Validates the filters: counts on the buttons, a click hides and shows that kind, and the choice is persisted. */
  it('filters by kind of difference', () => {
    const { el, ui, changed } = setup(makeState({ comparison: comparison() }));
    const labels = ['added', 'removed', 'changed'].map((s) => get(el, `[data-action=diff-${s}]`).textContent);
    expect(labels).toEqual(['Added 1', 'Removed 1', 'Changed 2']);
    expect(get(el, '.compare-bar').textContent).toContain('7 unchanged');
    get(el, '[data-action=diff-changed]').click();
    expect(paths(el)).toEqual(['Empty', 'OnlyDev']);
    expect(get(el, '[data-action=diff-changed]').getAttribute('aria-pressed')).toBe('false');
    expect([...ui.hiddenDiff!]).toEqual(['changed']);
    expect(changed).toHaveBeenCalled();
    get(el, '[data-action=diff-changed]').click();
    expect(paths(el)).toHaveLength(4);
  });

  /** Validates that search matches key paths and visible values of either side. */
  it('searches key paths and values of both sides', () => {
    const search = (query: string): (string | undefined)[] =>
      paths(setup(makeState({ comparison: comparison() }), { mode: 'tree', query, expanded: new Set() }).el);
    expect(search('PROD-DB')).toEqual(['Db:Host']);
    expect(search('onlydev')).toEqual(['OnlyDev']);
  });

  /** Validates that an empty list says why: equal sides, everything filtered out, or an unreadable side. */
  it('explains an empty list', () => {
    const text = (c: ComparisonState, hiddenDiff?: UiState['hiddenDiff']): string | null =>
      get(setup(makeState({ comparison: c }), { mode: 'tree', query: '', expanded: new Set(), hiddenDiff }).el, '.empty').textContent;
    expect(text(comparison({ rows: [] }))).toBe('No differences.');
    expect(text(comparison(), new Set(['added', 'removed', 'changed']))).toBe('No matches.');
    expect(text(comparison({ rows: [], failed: true }))).toBe('The compared configuration could not be read.');
  });
});
