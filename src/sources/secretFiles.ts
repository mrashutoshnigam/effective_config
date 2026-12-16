import * as path from 'node:path';
import type { Layer } from '../engine/types';

/**
 * Tells whether a file is named for secrets: its path relative to the project contains `secret`, in any case,
 * folder names included. Folders above the project do not count, so a checkout under `secret-client/` is not
 * masked whole.
 * @param projectDir Absolute project directory.
 * @param filePath Absolute path of the file.
 * @returns True when the file's values must be masked.
 */
export function isSecretNamed(projectDir: string, filePath: string): boolean {
  return path.relative(projectDir, filePath).toLowerCase().includes('secret');
}

/**
 * Marks the layers read from secret-named files as sensitive. Applied to every provider's layers in one place, so
 * a provider that does not think about file names still masks them.
 * @param layers The layers of one build.
 * @param projectDir Absolute project directory.
 * @returns The layers in the same order; marked ones are copies.
 */
export function markSecretFiles(layers: readonly Layer[], projectDir: string): Layer[] {
  return layers.map((layer) =>
    layer.filePath !== undefined && !layer.notSecret && isSecretNamed(projectDir, layer.filePath) ? { ...layer, sensitive: true } : layer);
}
