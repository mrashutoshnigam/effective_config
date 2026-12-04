import * as path from 'node:path';
import { getNodeValue, parseTree, printParseErrorCode, type ParseError } from 'jsonc-parser';
import type { Diagnostic, SourceLocation } from '../engine/types';
import { getLineCol, stripBom } from '../sources/jsonLayer';

/** A Go debug configuration from `.vscode/launch.json`, used as a profile. */
export interface GoLaunchConfig {
  /** Configuration name. */
  name: string;
  /** The configuration's `env` entries, values stringified. */
  env: Record<string, string>;
  /** Absolute path of the configuration's `envFile`, when it is a string. */
  envFile?: string;
  /** The configuration's `args`, stringified. */
  args: string[];
}

/** Parsed Go configurations and the problems met. */
export interface GoLaunchParseResult {
  /** Configurations in source order. */
  configs: GoLaunchConfig[];
  /** Problems met parsing the file. */
  diagnostics: Diagnostic[];
}

/**
 * Parses `.vscode/launch.json` (comments and trailing commas allowed, BOM ignored) and returns the Go
 * (`type: go`) configurations that have a string `name`.
 * @param text File contents.
 * @param filePath Path recorded in diagnostics' locations.
 * @param workspaceRoot Workspace folder; substituted for `${workspaceFolder}` and used to resolve a relative `envFile`.
 * @returns Configurations in source order. Invalid JSON or a non-object root yields none and one error.
 */
export function parseGoLaunchConfigs(text: string, filePath: string, workspaceRoot: string): GoLaunchParseResult {
  text = stripBom(text);
  /**
   * Builds the result of a file that cannot be used.
   * @param message The problem.
   * @param offset Where it is.
   * @returns No configurations and one error.
   */
  const fail = (message: string, offset: number): GoLaunchParseResult => {
    const location: SourceLocation = { filePath, ...getLineCol(text, offset) };
    return { configs: [], diagnostics: [{ severity: 'error', message, location }] };
  };
  if (text.trim() === '') {
    return { configs: [], diagnostics: [] };
  }
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length > 0) {
    return fail(`JSON parse error: ${printParseErrorCode(errors[0].error)}`, errors[0].offset);
  }
  if (!root) {
    return { configs: [], diagnostics: [] };
  }
  if (root.type !== 'object') {
    return fail('root must be an object', root.offset);
  }
  const list = root.children?.find((p) => p.children?.[0]?.value === 'configurations')?.children?.[1];
  const configs: GoLaunchConfig[] = [];
  for (const node of list?.type === 'array' ? list.children ?? [] : []) {
    if (node.type !== 'object') {
      continue;
    }
    const raw = getNodeValue(node) as Record<string, unknown>;
    if (raw.type !== 'go' || typeof raw.name !== 'string') {
      continue;
    }
    const env: Record<string, string> = {};
    if (raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env)) {
      for (const [k, v] of Object.entries(raw.env)) {
        env[k] = String(v);
      }
    }
    const config: GoLaunchConfig = { name: raw.name, env, args: Array.isArray(raw.args) ? raw.args.map(String) : [] };
    if (typeof raw.envFile === 'string') {
      const envFile = raw.envFile.split('${workspaceFolder}').join(workspaceRoot);
      config.envFile = path.isAbsolute(envFile) ? path.normalize(envFile) : path.join(workspaceRoot, envFile);
    }
    configs.push(config);
  }
  return { configs, diagnostics: [] };
}
