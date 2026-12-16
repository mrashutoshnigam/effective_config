import * as path from 'node:path';
import type { ConfigTemplate } from '../engine/gaps';
import { delimitedNameToKey } from '../engine/keys';
import { parseDotenv } from './dotenv';
import type { FileSystem } from './fileSystem';

/** The file in which a dotenv-style project documents the variables it needs. */
const ENV_EXAMPLE = '.env.example';

/**
 * Reads the variables a dotenv-style project declares in `.env.example`, with or without a value.
 * Variables the OS sets are left out: the app has them, although the panel only shows OS variables that
 * another layer defines. The example values are dropped, as they are never loaded.
 * @param access File system and OS environment of the provider.
 * @param dir Absolute project directory.
 * @param delimiter Delimiter splitting names into key segments; empty (default) keeps them whole.
 * @returns The declared keys, or undefined when the file does not exist.
 */
export async function readEnvExample(
  access: { fs: FileSystem; osEnv: Record<string, string> },
  dir: string,
  delimiter = '',
): Promise<ConfigTemplate | undefined> {
  const filePath = path.join(dir, ENV_EXAMPLE);
  const text = await access.fs.readFile(filePath);
  if (text === undefined) {
    return undefined;
  }
  const set = new Set(Object.keys(access.osEnv).map((name) => name.toLowerCase()));
  const parsed = parseDotenv(text, filePath, { bareKeys: true });
  const entries = parsed.entries
    .filter((e) => !set.has(e.name.toLowerCase()))
    .map((e) => ({ key: delimitedNameToKey(e.name, delimiter), value: null, location: e.location }));
  return { label: ENV_EXAMPLE, rule: 'missing', entries, diagnostics: parsed.diagnostics };
}
