import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { expect, it, vi } from 'vitest';
import { ECOSYSTEMS } from '../../src/hostEcosystems';

vi.mock('vscode', () => ({}));

/**
 * `package.json` lists the kinds `maskPatternsByEcosystem` accepts so VS Code flags a misspelt one, which would
 * otherwise mask nothing. Expected: exactly the kinds of the registered ecosystems, and no others allowed.
 */
it('maskPatternsByEcosystem declares every ecosystem kind', () => {
  const manifest = JSON.parse(readFileSync(path.join(__dirname, '../../package.json'), 'utf8')) as {
    contributes: { configuration: { properties: Record<string, { properties?: object; additionalProperties?: unknown }> } };
  };
  const schema = manifest.contributes.configuration.properties['effectiveConfig.maskPatternsByEcosystem'];
  expect(Object.keys(schema.properties ?? {}).sort()).toEqual(ECOSYSTEMS.map((e) => e.kind).sort());
  expect(schema.additionalProperties).toBe(false);
});
