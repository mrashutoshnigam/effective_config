import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { readDotnetSettings } from '../../src/dotnet/settings';
import type { SettingsSource } from '../../src/settings';

/**
 * Builds a settings source over a plain map.
 * @param values Values by key relative to the `effectiveConfig` section.
 * @returns The source.
 */
const source = (values: Record<string, unknown>): SettingsSource => ({ get: <T>(key: string) => values[key] as T | undefined });

describe('readDotnetSettings', () => {
  const DEFAULTS = { switchMappings: {}, hostEnvVars: true, userSecrets: true, diagnostics: [] };

  /** Validates the defaults and wrongly typed toggles. Expected: both toggles on and no mappings. */
  it('returns the defaults when nothing usable is configured', () => {
    expect(readDotnetSettings(source({}))).toEqual(DEFAULTS);
    expect(readDotnetSettings(source({ 'dotnet.hostEnvVars': 'no', 'dotnet.userSecrets': 0 }))).toEqual(DEFAULTS);
  });

  /** Validates that configured values are read. Expected: each lands in its place. */
  it('reads configured values', () => {
    expect(readDotnetSettings(source({
      'dotnet.switchMappings': { '-f': 'Feature:Enabled' }, 'dotnet.hostEnvVars': false, 'dotnet.userSecrets': false,
    }))).toEqual({ switchMappings: { '-f': 'Feature:Enabled' }, hostEnvVars: false, userSecrets: false, diagnostics: [] });
  });

  /** Validates mappings .NET would reject or never match. Expected: each is skipped with its own warning and the valid one is kept. */
  it('skips invalid mappings with a warning', () => {
    const r = readDotnetSettings(source({ 'dotnet.switchMappings': { f: 'A', '-e': '', '-n': 3, '-o': 'Ok', '-O': 'Again' } }));
    expect(r.switchMappings).toEqual({ '-o': 'Ok' });
    expect(r.diagnostics.map((d) => [d.severity, /\['(.+?)'\]/.exec(d.message)?.[1]])).toEqual([
      ['warning', 'f'], ['warning', '-e'], ['warning', '-n'], ['warning', '-O'],
    ]);
  });

  /** Validates a value that is not an object. Expected: one warning and no mappings. */
  it.each([[['-f']], ['-f'], [null]])('rejects a non-object value %j', (value) => {
    const r = readDotnetSettings(source({ 'dotnet.switchMappings': value }));
    expect(r.switchMappings).toEqual({});
    expect(r.diagnostics).toHaveLength(1);
  });

  /** Validates the manifest declarations. Expected: the defaults used in code, scoped per resource so each folder may differ. */
  it('matches the declarations in package.json', () => {
    const { properties } = (JSON.parse(readFileSync(path.join(__dirname, '../../package.json'), 'utf8')) as {
      contributes: { configuration: { properties: Record<string, unknown> } };
    }).contributes.configuration;
    expect(properties['effectiveConfig.dotnet.switchMappings']).toMatchObject({ type: 'object', default: {}, scope: 'resource' });
    expect(properties['effectiveConfig.dotnet.hostEnvVars']).toMatchObject({ type: 'boolean', default: true, scope: 'resource' });
    expect(properties['effectiveConfig.dotnet.userSecrets']).toMatchObject({ type: 'boolean', default: true, scope: 'resource' });
  });
});
