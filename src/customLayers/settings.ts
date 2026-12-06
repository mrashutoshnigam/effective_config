import type { Diagnostic } from '../engine/types';
import { globToRegExp } from '../engine/mask';

/** File formats a custom layer can be read as. */
export const CUSTOM_LAYER_FORMATS = ['json', 'yaml', 'dotenv', 'properties'] as const;

/** A file format a custom layer can be read as. */
export type CustomLayerFormat = (typeof CUSTOM_LAYER_FORMATS)[number];

/** Where a custom layer goes in the provider's merge order. */
export type CustomLayerPriority =
  | { position: 'highest' | 'lowest' }
  | { position: 'after' | 'before'; kind: string };

/** One valid entry of `effectiveConfig.layers.custom`, with defaults applied. */
export interface CustomLayerSpec {
  /** Position of the entry in the setting, used in diagnostics and the layer id. */
  index: number;
  /** File path relative to the project folder, or absolute; may contain `{env}`. */
  path: string;
  /** Format the file is read as. */
  format: CustomLayerFormat;
  /** Layer kind; `custom` unless set. */
  kind: string;
  /** Explicit sensitivity; unset means the secret-path rule decides. */
  sensitive?: boolean;
  /** Where the layer goes in the merge order. */
  priority: CustomLayerPriority;
  /** Globs of project folders the entry applies to; unset means every project. */
  projects?: string[];
}

/** Result of {@link parseCustomLayerSettings}. */
export interface CustomLayerSettings {
  /** The valid entries, in setting order. */
  specs: CustomLayerSpec[];
  /** One warning per skipped entry, or one for a setting that is not a list. */
  diagnostics: Diagnostic[];
}

/** Name of the setting, used as the prefix of every diagnostic. */
export const CUSTOM_LAYERS_SETTING = 'effectiveConfig.layers.custom';

/** Accepted priority forms; the kind after `after:` / `before:` has no whitespace. Mirrored in `package.json`. */
const PRIORITY_PATTERN = /^(?:(highest|lowest)|(after|before):(\S+))$/i;

/** The formats as a sentence, for diagnostics. */
const FORMAT_LIST = 'json, yaml, dotenv or properties';

/** The message for an invalid priority. */
const PRIORITY_MESSAGE = 'priority must be highest, lowest, after:<kind> or before:<kind>';

/**
 * Infers the format of a custom layer from its file name.
 * @param filePath Path or file name; may contain `{env}`.
 * @returns The format, or undefined when the extension names none: `.json`, `.yaml`/`.yml`,
 * `.properties`, or a file named `.env` or starting with `.env` (`.env.local`, `.env.{env}`).
 */
export function inferFormat(filePath: string): CustomLayerFormat | undefined {
  const name = filePath.replace(/\\/g, '/').split('/').pop()!.toLowerCase();
  if (name === '.env' || name.startsWith('.env.')) {
    return 'dotenv';
  }
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  switch (ext) {
    case 'json':
      return 'json';
    case 'yaml':
    case 'yml':
      return 'yaml';
    case 'properties':
      return 'properties';
    default:
      return undefined;
  }
}

/**
 * Parses a priority string.
 * @param value The raw value.
 * @returns The priority, or undefined when the value is not one of the accepted forms.
 */
function parsePriority(value: string): CustomLayerPriority | undefined {
  const match = PRIORITY_PATTERN.exec(value.trim());
  if (!match) {
    return undefined;
  }
  if (match[1]) {
    return { position: match[1].toLowerCase() as 'highest' | 'lowest' };
  }
  return { position: match[2].toLowerCase() as 'after' | 'before', kind: match[3] };
}

/**
 * Validates one entry of the setting.
 * @param raw The raw entry.
 * @param index Its position in the setting.
 * @returns The entry with defaults applied, or the problem (without the setting prefix) that skips it.
 */
function parseEntry(raw: unknown, index: number): CustomLayerSpec | string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return 'each entry must be an object with a path';
  }
  const entry = raw as Record<string, unknown>;
  if (typeof entry.path !== 'string' || entry.path.trim() === '') {
    return 'path must be a non-empty string';
  }
  const filePath = entry.path.trim();
  let format: CustomLayerFormat | undefined;
  if (entry.format === undefined) {
    format = inferFormat(filePath);
    if (!format) {
      return `format cannot be inferred from the file name; set format to ${FORMAT_LIST}`;
    }
  } else if (typeof entry.format === 'string' && (CUSTOM_LAYER_FORMATS as readonly string[]).includes(entry.format)) {
    format = entry.format as CustomLayerFormat;
  } else {
    return `format must be ${FORMAT_LIST}`;
  }
  if (entry.kind !== undefined && (typeof entry.kind !== 'string' || entry.kind.trim() === '')) {
    return 'kind must be a non-empty string';
  }
  if (entry.sensitive !== undefined && typeof entry.sensitive !== 'boolean') {
    return 'sensitive must be true or false';
  }
  if (entry.projects !== undefined && !(Array.isArray(entry.projects) && entry.projects.every((p) => typeof p === 'string'))) {
    return 'projects must be a list of strings';
  }
  let priority: CustomLayerPriority = { position: 'highest' };
  if (entry.priority !== undefined) {
    const parsed = typeof entry.priority === 'string' ? parsePriority(entry.priority) : undefined;
    if (!parsed) {
      return PRIORITY_MESSAGE;
    }
    priority = parsed;
  }
  return {
    index,
    path: filePath,
    format,
    kind: typeof entry.kind === 'string' ? entry.kind.trim() : 'custom',
    ...(typeof entry.sensitive === 'boolean' ? { sensitive: entry.sensitive } : {}),
    priority,
    ...(Array.isArray(entry.projects) ? { projects: [...(entry.projects as string[])] } : {}),
  };
}

/**
 * Validates the raw value of `effectiveConfig.layers.custom`. An invalid entry is skipped with a
 * warning naming its index; the other entries still load. Messages never quote a file value.
 * @param raw The setting value as read from VS Code.
 * @returns The valid entries with defaults applied, and the warnings.
 */
export function parseCustomLayerSettings(raw: unknown): CustomLayerSettings {
  if (raw === undefined || raw === null) {
    return { specs: [], diagnostics: [] };
  }
  if (!Array.isArray(raw)) {
    return { specs: [], diagnostics: [{ severity: 'warning', message: `${CUSTOM_LAYERS_SETTING} must be a list of layer entries; ignored` }] };
  }
  const specs: CustomLayerSpec[] = [];
  const diagnostics: Diagnostic[] = [];
  raw.forEach((item, index) => {
    const parsed = parseEntry(item, index);
    if (typeof parsed === 'string') {
      diagnostics.push({ severity: 'warning', message: `${CUSTOM_LAYERS_SETTING}[${index}]: ${parsed}; skipped` });
    } else {
      specs.push(parsed);
    }
  });
  return { specs, diagnostics };
}

/**
 * Tells whether an entry applies to a project.
 * @param spec The entry; only its `projects` globs are read.
 * @param relativeDir The project folder relative to its workspace folder, with `/`; `.` for the
 * workspace folder itself.
 * @returns True when the entry has no `projects` filter or one glob matches (case-insensitively, `*`
 * spanning `/`).
 */
export function appliesToProject(spec: Pick<CustomLayerSpec, 'projects'>, relativeDir: string): boolean {
  return spec.projects === undefined || spec.projects.some((glob) => globToRegExp(glob.replace(/\\/g, '/')).test(relativeDir));
}
