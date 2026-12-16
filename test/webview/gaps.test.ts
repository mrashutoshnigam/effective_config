// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { GapReport, GapRow, ViewState, WebviewMessage } from '../../src/panel/messages';
import { render, type UiState } from '../../src/webview/render';

/** One gap of each kind. */
const ROWS: GapRow[] = [
  { kind: 'missing', path: 'API_TOKEN', layerLabel: '.env.example', locationId: 'G0' },
  { kind: 'blank', path: 'Api:Key', layerLabel: 'appsettings.json', locationId: 'G1' },
  { kind: 'single', path: 'PROD_ONLY', environment: 'production', layerLabel: 'OS' },
];

/** Builds a report over two environments. */
function report(extra: Partial<GapReport> = {}): GapReport {
  return { template: '.env.example', environments: ['development', 'production'], rows: ROWS, ...extra };
}

/** Renders a state with the given report (undefined: closed) into a fresh container. */
function setup(gaps?: GapReport, query = '') {
  const el = document.createElement('div');
  document.body.replaceChildren(el);
  const post = vi.fn<(m: WebviewMessage) => void>();
  const ui: UiState = { mode: 'tree', query, expanded: new Set() };
  const state: ViewState = {
    projects: [{ id: 'p', name: 'Api', kind: 'python', tag: '[Py]' }], projectId: 'p', profiles: [], environments: ['development', 'production'],
    environment: 'development', diagnostics: [], label: 'label', gaps,
    root: { segment: '', path: '', masked: false, revealed: false, sensitive: false, overridden: [], isArray: false, flags: [], children: [] },
  };
  render(el, state, ui, post);
  return { el, post };
}

/** Finds a control by selector; fails the test when it is missing. */
function get<T extends HTMLElement = HTMLElement>(el: HTMLElement, selector: string): T {
  const found = el.querySelector<T>(selector);
  expect(found, selector).not.toBeNull();
  return found!;
}

describe('Gaps button', () => {
  /** Validates that the button opens a closed report and closes an open one, and tells which it is. */
  it.each([[undefined, 'false', true], [report(), 'true', false]] as const)('toggles the report', (gaps, pressed, open) => {
    const { el, post } = setup(gaps);
    const b = get(el, '[data-action=gaps]');
    expect(b.getAttribute('aria-pressed')).toBe(pressed);
    b.click();
    expect(post).toHaveBeenCalledWith({ type: 'gaps', open });
  });

  /** Validates that the tree/flat toggle, which has no effect on the report, is disabled while it is open. */
  it('disables the tree/flat toggle while open', () => {
    expect(get<HTMLButtonElement>(setup(report()).el, '[data-action=mode]').disabled).toBe(true);
    expect(get<HTMLButtonElement>(setup().el, '[data-action=mode]').disabled).toBe(false);
  });
});

describe('gap report', () => {
  /** Validates the grouping: a heading with a count per kind, then its keys; the single kind names the environment. */
  it('groups the keys by kind', () => {
    const { el } = setup(report());
    expect([...el.querySelectorAll('.body h2')].map((h) => h.textContent)).toEqual([
      'Missing: declared but not set in development (1)', 'Still blank in development (1)', 'Only in one environment (1)',
    ]);
    expect([...el.querySelectorAll<HTMLElement>('.row.gap')].map((r) => r.dataset.path)).toEqual(['API_TOKEN', 'Api:Key', 'PROD_ONLY']);
    expect(get(el, '[data-path=PROD_ONLY]').textContent).toContain('production');
  });

  /** Validates click-through: the source button posts the position; a source without one is plain text. */
  it('opens the source of a key', () => {
    const { el, post } = setup(report());
    get(el, '[data-path=API_TOKEN] [data-action=openSource]').click();
    expect(post).toHaveBeenCalledWith({ type: 'openSource', locationId: 'G0' });
    expect(el.querySelector('[data-path=PROD_ONLY] button')).toBeNull();
  });

  /** Validates that the search filters key paths, drops empty groups, and says so when nothing is left. */
  it('filters by search', () => {
    const { el } = setup(report(), 'token');
    expect(el.querySelectorAll('.row.gap')).toHaveLength(1);
    expect(el.querySelectorAll('.body h2')).toHaveLength(1);
    expect(get(setup(report(), 'zzz').el, '.empty').textContent).toBe('No matches.');
  });

  /** Validates that the report names what it checked, so an empty one cannot be mistaken for an unchecked project. */
  it.each([
    [report({ rows: [] }), 'Checked development against .env.example. Compared the environments development, production.'],
    [report({ rows: [], template: undefined, environments: ['development'] }), 'No file declares expected keys. Fewer than two environments could be compared.'],
  ])('says what was checked', (gaps, text) => {
    const { el } = setup(gaps);
    expect(get(el, '.gaps-checked').textContent).toBe(text);
    expect(get(el, '.empty').textContent).toBe('No gaps found.');
  });

  /** Validates that a key is shown as text, so a hostile name in a file cannot inject markup. */
  it('never parses a key as HTML', () => {
    const { el } = setup(report({ rows: [{ kind: 'missing', path: '<img src=x>', layerLabel: '<b>x</b>' }] }));
    expect(el.querySelector('img, b')).toBeNull();
  });
});
