import { formatEnvVarName, formatKeyPath, normalizeKey } from '../engine/keys';
import { toEnvLines, toFlatJson, toNestedJson, type ExportFormat } from '../engine/export';
import type { KeyStyle, MergedEntry } from '../engine/types';

/** Placeholder emitted instead of a masked secret value. */
const MASKED_VALUE = '***';

/** One entry of the Export quick pick. */
export interface ExportChoice {
  /** Text shown in the quick pick. */
  label: string;
  /** Format to export in. */
  format: ExportFormat;
  /** True to include sensitive values in plain text. */
  revealAll: boolean;
}

/** The export choices in their usual order. */
const EXPORT_CHOICES: readonly ExportChoice[] = [
  { label: 'JSON', format: 'json', revealAll: false },
  { label: 'Flat JSON', format: 'flat', revealAll: false },
  { label: 'KEY=value', format: 'env', revealAll: false },
  { label: 'JSON (reveal all)', format: 'json', revealAll: true },
  { label: 'Flat JSON (reveal all)', format: 'flat', revealAll: true },
  { label: 'KEY=value (reveal all)', format: 'env', revealAll: true },
];

/**
 * Lists the export choices with the masked form of the default format first, so Enter picks it.
 * @param defaultFormat The configured default format.
 * @returns Every choice once.
 */
export function exportChoices(defaultFormat: ExportFormat): ExportChoice[] {
  const isDefault = (c: ExportChoice): boolean => c.format === defaultFormat && !c.revealAll;
  return [...EXPORT_CHOICES.filter(isDefault), ...EXPORT_CHOICES.filter((c) => !isDefault(c))];
}

/**
 * Computes the text to copy for one entry.
 * @param entries Merged entries of the current render.
 * @param path Key path of the entry (case-insensitive).
 * @param what Which representation to copy.
 * @param revealed Key paths whose sensitive values are currently revealed (case-insensitive).
 * @param separator Separator used for env var names; defaults to `__`.
 * @param style Optional key style for key path and env var name.
 * @returns The text, or `undefined` when the value is masked (sensitive and not revealed) or unknown.
 * `keyPath` and `envVarName` also work for paths without an entry (section rows) and are built from `path`.
 */
export function copyText(
  entries: MergedEntry[],
  path: string,
  what: 'value' | 'keyPath' | 'envVarName',
  revealed: Set<string>,
  separator = '__',
  style?: KeyStyle,
): string | undefined {
  const norm = normalizeKey(path);
  const entry = entries.find((e) => normalizeKey(e.key) === norm);
  if (!entry) {
    switch (what) {
      case 'keyPath':
        return formatKeyPath(path, style);
      case 'envVarName':
        return formatEnvVarName(path, separator, style);
      case 'value':
        return undefined;
    }
  }
  switch (what) {
    case 'keyPath':
      return formatKeyPath(entry.key, style);
    case 'envVarName':
      return formatEnvVarName(entry.key, separator, style);
    case 'value': {
      if (entry.sensitive && ![...revealed].some((r) => normalizeKey(r) === norm)) {
        return undefined;
      }
      return entry.value ?? '';
    }
  }
}

/**
 * Renders all entries for export.
 * Individual reveals are ignored: sensitive values are written as `***` unless `revealAll` is set.
 * @param entries Merged entries.
 * @param format `json` for nested JSON, `flat` for JSON keyed by full path, `env` for `NAME=value` lines.
 * @param revealAll True to include sensitive values in plain text.
 * @param separator Separator used for env var names in `env` format; defaults to `__`.
 * @param style Optional key style for key paths in `flat` format and env var names.
 * @returns The export text.
 */
export function exportText(
  entries: MergedEntry[],
  format: ExportFormat,
  revealAll: boolean,
  separator = '__',
  style?: KeyStyle,
): string {
  const valueOf = (e: MergedEntry): string | null => (e.sensitive && !revealAll ? MASKED_VALUE : e.value);
  switch (format) {
    case 'json':
      return toNestedJson(entries, valueOf);
    case 'flat':
      return toFlatJson(entries, valueOf, style);
    case 'env':
      return toEnvLines(entries, valueOf, separator, style);
  }
}
