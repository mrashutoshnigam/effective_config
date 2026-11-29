import * as path from 'node:path';
import { parseTree, getNodeValue, printParseErrorCode, ParseError } from 'jsonc-parser';
import type { Diagnostic, SourceLocation } from '../engine/types';
import { getLineCol, stripBom } from '../sources/jsonLayer';

/** A Java debug configuration from `.vscode/launch.json`, used as a Spring Boot launch profile. */
export interface JavaLaunchConfig {
  /** Configuration name. */
  name: string;
  /** The configuration's `projectName`, when it is a string. */
  projectName?: string;
  /** Absolute working directory, variables expanded, when `cwd` is a string. */
  cwd?: string;
  /** The configuration's `env` entries, variables expanded, values stringified. */
  env: Record<string, string>;
  /** Absolute path of the configuration's `envFile`, when it is a string. */
  envFile?: string;
  /** Java system properties from `vmArgs` (`-Dk=v`; `-Dk` gives an empty value). */
  systemProperties: Record<string, string>;
  /** Command-line properties from `args` (`--k=v`; `--k` gives an empty value). */
  commandLine: Record<string, string>;
}

/** Values used to expand `${...}` variables in launch configurations. */
export interface LaunchContext {
  /** Workspace folder; substituted for `${workspaceFolder}` and used to resolve relative paths. */
  workspaceFolder: string;
  /** OS environment used for `${env:NAME}`. */
  osEnv: Record<string, string>;
}

/**
 * Expands `${workspaceFolder}`, `${workspaceFolderBasename}` and `${env:NAME}` (unset variables become empty).
 * @param value Text to expand.
 * @param ctx Expansion context.
 * @returns The expanded text.
 */
function expandVars(value: string, ctx: LaunchContext): string {
  return value
    .split('${workspaceFolder}').join(ctx.workspaceFolder)
    .split('${workspaceFolderBasename}').join(path.basename(ctx.workspaceFolder))
    .replace(/\$\{env:([^}]*)\}/g, (_m, name: string) => (Object.hasOwn(ctx.osEnv, name) ? ctx.osEnv[name] : ''));
}

/**
 * Splits an argument string on whitespace, keeping double-quoted runs together (quotes are removed).
 * @param text Argument string.
 * @returns The tokens.
 */
function splitArgs(text: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let started = false;
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') {
      quoted = !quoted;
      started = true;
    } else if (!quoted && /\s/.test(ch)) {
      if (started) {
        tokens.push(current);
      }
      current = '';
      started = false;
    } else {
      current += ch;
      started = true;
    }
  }
  if (started) {
    tokens.push(current);
  }
  return tokens;
}

/**
 * Normalizes a launch argument field (string or string array) to expanded tokens.
 * @param raw The raw JSON value.
 * @param ctx Expansion context.
 * @returns Expanded tokens; empty when the value is neither a string nor an array.
 */
function argTokens(raw: unknown, ctx: LaunchContext): string[] {
  const tokens = typeof raw === 'string'
    ? splitArgs(raw)
    : Array.isArray(raw) ? raw.filter((t): t is string => typeof t === 'string') : [];
  return tokens.map((t) => expandVars(t, ctx));
}

/**
 * Collects `<prefix>key[=value]` tokens into a map; other tokens are ignored.
 * @param tokens Argument tokens.
 * @param prefix `-D` or `--`.
 * @returns Key to value (empty string when no `=`).
 */
function collectProps(tokens: string[], prefix: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const token of tokens) {
    if (!token.startsWith(prefix) || token.length === prefix.length) {
      continue;
    }
    const body = token.slice(prefix.length);
    const eq = body.indexOf('=');
    if (eq === 0) {
      continue;
    }
    out[eq < 0 ? body : body.slice(0, eq)] = eq < 0 ? '' : body.slice(eq + 1);
  }
  return out;
}

/**
 * Parses `.vscode/launch.json` (comments and trailing commas allowed, BOM ignored) and returns the
 * `java` configurations that have a string `name`.
 * @param text File contents.
 * @param filePath Path recorded in diagnostics' locations.
 * @param ctx Workspace folder and OS environment for variable expansion and path resolution.
 * @returns Configurations in source order and diagnostics. Invalid JSON or a non-object root yields no
 * configurations and one error; empty text or missing/non-array `configurations` yields neither.
 */
export function parseJavaLaunchConfigs(
  text: string,
  filePath: string,
  ctx: LaunchContext,
): { configs: JavaLaunchConfig[]; diagnostics: Diagnostic[] } {
  text = stripBom(text);
  /**
   * Converts a character offset into a source location of the launch file.
   * @param offset 0-based character offset in the text.
   * @returns The location.
   */
  const loc = (offset: number): SourceLocation => ({ filePath, ...getLineCol(text, offset) });
  /**
   * Builds the result for an unreadable file: no configurations and one error.
   * @param message Error message.
   * @param offset Character offset the error points at.
   * @returns The failed result.
   */
  const fail =(message: string, offset: number): { configs: JavaLaunchConfig[]; diagnostics: Diagnostic[] } =>
    ({ configs: [], diagnostics: [{ severity: 'error', message, location: loc(offset) }] });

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

  const listNode = root.children?.find((p) => p.children?.[0]?.value === 'configurations')?.children?.[1];
  const configs: JavaLaunchConfig[] = [];
  if (listNode?.type !== 'array') {
    return { configs, diagnostics: [] };
  }
  for (const node of listNode.children ?? []) {
    if (node.type !== 'object') {
      continue;
    }
    const raw = getNodeValue(node) as Record<string, unknown>;
    if (raw.type !== 'java' || typeof raw.name !== 'string') {
      continue;
    }
    const env: Record<string, string> = {};
    if (raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env)) {
      for (const [k, v] of Object.entries(raw.env)) {
        env[k] = expandVars(String(v), ctx);
      }
    }
    const config: JavaLaunchConfig = {
      name: raw.name,
      env,
      systemProperties: collectProps(argTokens(raw.vmArgs, ctx), '-D'),
      commandLine: collectProps(argTokens(raw.args, ctx), '--'),
    };
    if (typeof raw.projectName === 'string') {
      config.projectName = raw.projectName;
    }
    if (typeof raw.cwd === 'string') {
      config.cwd = path.resolve(ctx.workspaceFolder, expandVars(raw.cwd, ctx));
    }
    if (typeof raw.envFile === 'string') {
      config.envFile = path.resolve(ctx.workspaceFolder, expandVars(raw.envFile, ctx));
    }
    configs.push(config);
  }
  return { configs, diagnostics: [] };
}

/**
 * Profiles the configuration sets: `args` `--spring.profiles.active`, then `vmArgs`
 * `-Dspring.profiles.active`, then env `SPRING_PROFILES_ACTIVE`.
 * @param config Launch configuration.
 * @returns The profile list text, or undefined when none is set.
 */
export function configProfiles(config: JavaLaunchConfig): string | undefined {
  return config.commandLine['spring.profiles.active']
    ?? config.systemProperties['spring.profiles.active']
    ?? config.env.SPRING_PROFILES_ACTIVE;
}

/**
 * Whether a configuration is listed for a project: `projectName` equals the project name, or `cwd`
 * resolves to the project directory (case-insensitive on win32). A configuration with neither field applies to all.
 * @param config Launch configuration.
 * @param project Project name and absolute directory.
 * @returns True when the configuration applies to the project.
 */
export function configAppliesTo(config: JavaLaunchConfig, project: { name: string; dir: string }): boolean {
  if (config.projectName === undefined && config.cwd === undefined) {
    return true;
  }
  if (config.projectName !== undefined && config.projectName === project.name) {
    return true;
  }
  if (config.cwd !== undefined) {
    /**
     * Normalizes a path for comparison, ignoring case on win32.
     * @param p Path to normalize.
     * @returns The normalized path.
     */
    const norm = (p: string): string => (process.platform === 'win32' ? path.normalize(p).toLowerCase() : path.normalize(p));
    /**
     * Removes trailing separators.
     * @param p Path to strip.
     * @returns The path without trailing separators.
     */
    const strip =(p: string): string => p.replace(/[\\/]+$/, '');
    return strip(norm(config.cwd)) === strip(norm(project.dir));
  }
  return false;
}
