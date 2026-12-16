import type { DiffStatus } from '../engine/diff';
import { EXPORT_FORMATS, type ExportFormat } from '../engine/export';
import type { GapKind } from '../engine/gaps';
import type { Diagnostic, NodeFlag } from '../engine/types';

/** A node of the tree sent to the webview. Raw secret values are never included while masked. */
export interface ViewNode {
  /** Last key segment. */
  segment: string;
  /** Full `:`-separated path. */
  path: string;
  /** Effective value; `null` when masked, absent when the node has no direct value. */
  value?: string | null;
  /** True when the value is hidden because it is sensitive and not revealed. */
  masked: boolean;
  /** True when the node is sensitive and currently revealed. */
  revealed: boolean;
  /** True when the value is considered sensitive. */
  sensitive: boolean;
  /** The winning source. */
  winner?: { layerLabel: string; locationId?: string; references?: string[] };
  /** Overridden contributions, lowest priority first. */
  overridden: { layerLabel: string; value: string | null; masked: boolean; locationId?: string; references?: string[] }[];
  /** True when the children are array items. */
  isArray: boolean;
  /** Oddity flags. */
  flags: NodeFlag[];
  /** Child nodes. */
  children: ViewNode[];
}

/** One side of a {@link DiffRow}. */
export interface DiffSide {
  /** Effective value; `null` when the row is masked or the key is an empty section. */
  value: string | null;
  /** Label of the winning layer. */
  layerLabel: string;
  /** Id of the winning source position, when known. */
  locationId?: string;
}

/** A key that differs between the two compared selections. Values of a masked row are never included. */
export interface DiffRow {
  /** Full `:`-separated path. */
  path: string;
  /** How the key differs; `added` means only the compared selection has it. */
  status: DiffStatus;
  /** True when the key is sensitive on either side, which hides both values. */
  masked: boolean;
  /** The shown selection's side; absent for an added key. */
  left?: DiffSide;
  /** The compared selection's side; absent for a removed key. */
  right?: DiffSide;
}

/** The comparison of the shown selection with another one. */
export interface ComparisonState {
  /** Compared profile, when any. */
  profile?: string;
  /** Compared environment. */
  environment: string;
  /** The keys that differ. */
  rows: DiffRow[];
  /** Number of keys with equal values. */
  unchanged: number;
  /** True when the compared selection could not be read; `rows` is then empty. */
  failed: boolean;
}

/** A key of the gap report. Never carries a value. */
export interface GapRow {
  /** Why the key is a gap. */
  kind: GapKind;
  /** Full `:`-separated path. */
  path: string;
  /** The one environment that sets the key, for `single`. */
  environment?: string;
  /** Label of the source declaring or setting the key. */
  layerLabel: string;
  /** Id of the source position, when known. */
  locationId?: string;
}

/** The gap report of the shown project. */
export interface GapReport {
  /** Name of the file declaring keys; absent when the project has none. */
  template?: string;
  /** The environments that were compared. */
  environments: string[];
  /** The gaps, grouped by kind. */
  rows: GapRow[];
}

/** The complete view state the host posts to the webview. */
export interface ViewState {
  /** Projects that can be switched to. */
  projects: { id: string; name: string; kind: string; tag: string }[];
  /** The shown project's id. */
  projectId: string;
  /** Available launch profile names. */
  profiles: string[];
  /** Selected profile, when any. */
  profile?: string;
  /** Available environment names. */
  environments: string[];
  /** Selected environment. */
  environment: string;
  /** Root of the (masked) configuration tree. */
  root: ViewNode;
  /** Diagnostics to show as banners. */
  diagnostics: Diagnostic[];
  /** Merge-order label shown verbatim in the UI. */
  label: string;
  /** The comparison with another selection; absent while comparing is off. */
  comparison?: ComparisonState;
  /** The gap report; absent while it is closed. Never present together with a comparison. */
  gaps?: GapReport;
}

/** Messages from the host to the webview. */
export type HostMessage = { type: 'state'; state: ViewState };

/**
 * A change of the compared selection, read like a `select` message: a profile brings its environment, `null`
 * clears the profile, and what is absent stays as it is (at first, as in the shown selection).
 */
export interface CompareTarget {
  /** Profile to compare with, or `null` for none. */
  profile?: string | null;
  /** Environment to compare with. */
  environment?: string;
}

/** Messages from the webview to the host. */
export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'select'; projectId?: string; profile?: string | null; environment?: string }
  | { type: 'reveal'; path: string; revealed: boolean }
  | { type: 'openSource'; locationId: string }
  | { type: 'copy'; path: string; what: 'value' | 'keyPath' | 'envVarName' }
  | { type: 'exportMenu' }
  | { type: 'export'; format: ExportFormat; revealAll: boolean }
  | { type: 'refresh' }
  | { type: 'compare'; target: CompareTarget | null }
  | { type: 'gaps'; open: boolean };

/** Checks one message body (already known to be an object) for its type. */
type Validator = (m: Record<string, unknown>) => boolean;

/** True when the value is undefined or a string. */
const optString = (v: unknown): boolean => v === undefined || typeof v === 'string';

/** True when the value is a well-formed {@link CompareTarget} or `null`. */
const isCompareTarget = (v: unknown): boolean => {
  if (typeof v !== 'object') {
    return false;
  }
  const { profile, environment } = (v ?? {}) as Record<string, unknown>;
  return (profile === null || optString(profile)) && optString(environment);
};

/**
 * One validator per {@link WebviewMessage} type. The mapped type makes the table exhaustive: adding a
 * message type without a validator fails type-checking, so the protocol and its guard cannot drift.
 */
const VALIDATORS: { [K in WebviewMessage['type']]: Validator } = {
  ready: () => true,
  refresh: () => true,
  exportMenu: () => true,
  select: (m) => optString(m.projectId) && (m.profile === null || optString(m.profile)) && optString(m.environment),
  reveal: (m) => typeof m.path === 'string' && typeof m.revealed === 'boolean',
  openSource: (m) => typeof m.locationId === 'string',
  copy: (m) => typeof m.path === 'string' && (m.what === 'value' || m.what === 'keyPath' || m.what === 'envVarName'),
  export: (m) => EXPORT_FORMATS.includes(m.format as ExportFormat) && typeof m.revealAll === 'boolean',
  compare: (m) => isCompareTarget(m.target),
  gaps: (m) => typeof m.open === 'boolean',
};

/** The message types of the webview-to-host protocol. */
export const WEBVIEW_MESSAGE_TYPES = Object.keys(VALIDATORS) as WebviewMessage['type'][];

/**
 * Type guard validating the shape of a message received from the webview.
 * @param value Anything received over the webview channel.
 * @returns True when `value` is a well-formed {@link WebviewMessage}.
 */
export function isWebviewMessage(value: unknown): value is WebviewMessage {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const m = value as Record<string, unknown>;
  return typeof m.type === 'string' && Object.hasOwn(VALIDATORS, m.type) && VALIDATORS[m.type as WebviewMessage['type']](m);
}
