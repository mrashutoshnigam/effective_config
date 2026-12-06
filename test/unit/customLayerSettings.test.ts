import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import {
  appliesToProject,
  CUSTOM_LAYER_FORMATS,
  inferFormat,
  parseCustomLayerSettings,
} from '../../src/customLayers/settings';

describe('inferFormat', () => {
  /**
   * Validates format inference from the file name. Expected: `.json`, `.yaml`/`.yml` (any case),
   * `.properties`, `.env` and names starting with `.env` (`.env.local`, `.env.{env}`) map to their format;
   * anything else gives undefined.
   */
  it('infers the format from the extension or a .env name', () => {
    expect(inferFormat('config/local.json')).toBe('json');
    expect(inferFormat('config/local.YAML')).toBe('yaml');
    expect(inferFormat('local.yml')).toBe('yaml');
    expect(inferFormat('app.properties')).toBe('properties');
    expect(inferFormat('.env')).toBe('dotenv');
    expect(inferFormat('conf/.env.{env}')).toBe('dotenv');
    expect(inferFormat('settings.toml')).toBeUndefined();
    expect(inferFormat('Makefile')).toBeUndefined();
  });
});

describe('parseCustomLayerSettings', () => {
  /**
   * Validates defaults for a minimal entry. Expected: the format is inferred, kind is `custom`,
   * priority is `highest`, `sensitive` and `projects` stay unset, the index is the setting position,
   * and there are no diagnostics.
   */
  it('applies defaults to a minimal entry', () => {
    expect(parseCustomLayerSettings([{ path: 'config/local.yaml' }])).toEqual({
      specs: [{ index: 0, path: 'config/local.yaml', format: 'yaml', kind: 'custom', priority: { position: 'highest' } }],
      diagnostics: [],
    });
  });

  /**
   * Validates every field and priority form. Expected: an explicit format wins over the extension,
   * `kind`, `sensitive` and `projects` are kept, `lowest`, `after:json` and `before:envOs` are parsed
   * (case of the keyword ignored, kind kept as written).
   */
  it('reads every field and priority form', () => {
    const { specs, diagnostics } = parseCustomLayerSettings([
      { path: 'a.txt', format: 'dotenv', kind: 'local', sensitive: true, priority: 'lowest', projects: ['src/*'] },
      { path: 'b.json', priority: 'After:json' },
      { path: 'c.json', priority: 'before:envOs' },
      { path: 'd.json', priority: 'HIGHEST' },
    ]);
    expect(diagnostics).toEqual([]);
    expect(specs).toEqual([
      { index: 0, path: 'a.txt', format: 'dotenv', kind: 'local', sensitive: true, priority: { position: 'lowest' }, projects: ['src/*'] },
      { index: 1, path: 'b.json', format: 'json', kind: 'custom', priority: { position: 'after', kind: 'json' } },
      { index: 2, path: 'c.json', format: 'json', kind: 'custom', priority: { position: 'before', kind: 'envOs' } },
      { index: 3, path: 'd.json', format: 'json', kind: 'custom', priority: { position: 'highest' } },
    ]);
  });

  /**
   * Validates that bad entries are skipped with a warning naming their index and the problem, while
   * good entries around them still load. Expected: one warning per bad entry, in order, never quoting
   * a value other than the setting's own field names; the valid entry keeps its original index (6).
   */
  it('skips bad entries with a warning each', () => {
    const { specs, diagnostics } = parseCustomLayerSettings([
      'config/local.yaml',
      { format: 'json' },
      { path: '  ' },
      { path: 'x.toml' },
      { path: 'x.json', format: 'xml' },
      { path: 'x.json', priority: 'after:' },
      { path: 'ok.json' },
      { path: 'x.json', kind: 3 },
      { path: 'x.json', sensitive: 'yes' },
      { path: 'x.json', projects: 'src' },
      { path: 'x.json', priority: 'middle' },
    ]);
    expect(specs.map((s) => s.index)).toEqual([6]);
    expect(diagnostics).toEqual([
      { severity: 'warning', message: 'effectiveConfig.layers.custom[0]: each entry must be an object with a path; skipped' },
      { severity: 'warning', message: 'effectiveConfig.layers.custom[1]: path must be a non-empty string; skipped' },
      { severity: 'warning', message: 'effectiveConfig.layers.custom[2]: path must be a non-empty string; skipped' },
      { severity: 'warning', message: 'effectiveConfig.layers.custom[3]: format cannot be inferred from the file name; set format to json, yaml, dotenv or properties; skipped' },
      { severity: 'warning', message: 'effectiveConfig.layers.custom[4]: format must be json, yaml, dotenv or properties; skipped' },
      { severity: 'warning', message: 'effectiveConfig.layers.custom[5]: priority must be highest, lowest, after:<kind> or before:<kind>; skipped' },
      { severity: 'warning', message: 'effectiveConfig.layers.custom[7]: kind must be a non-empty string; skipped' },
      { severity: 'warning', message: 'effectiveConfig.layers.custom[8]: sensitive must be true or false; skipped' },
      { severity: 'warning', message: 'effectiveConfig.layers.custom[9]: projects must be a list of strings; skipped' },
      { severity: 'warning', message: 'effectiveConfig.layers.custom[10]: priority must be highest, lowest, after:<kind> or before:<kind>; skipped' },
    ]);
  });

  /**
   * Validates the value types the setting itself can have. Expected: unset or `[]` gives nothing; a
   * non-array value gives one warning and no entries.
   */
  it('accepts unset and empty values and warns on a non-array value', () => {
    expect(parseCustomLayerSettings(undefined)).toEqual({ specs: [], diagnostics: [] });
    expect(parseCustomLayerSettings([])).toEqual({ specs: [], diagnostics: [] });
    expect(parseCustomLayerSettings({ path: 'a.json' })).toEqual({
      specs: [],
      diagnostics: [{ severity: 'warning', message: 'effectiveConfig.layers.custom must be a list of layer entries; ignored' }],
    });
  });
});

describe('appliesToProject', () => {
  /**
   * Validates the `projects` filter. Expected: no filter applies everywhere; globs match the project
   * folder relative to its workspace folder case-insensitively with `*` spanning `/`; `.` names the
   * workspace folder itself.
   */
  it('matches project folders against the projects globs', () => {
    const spec = { projects: ['src/*', '.'] };
    expect(appliesToProject({}, 'anything')).toBe(true);
    expect(appliesToProject(spec, 'src/Api')).toBe(true);
    expect(appliesToProject(spec, 'SRC/deep/Api')).toBe(true);
    expect(appliesToProject(spec, '.')).toBe(true);
    expect(appliesToProject(spec, 'tools/Cli')).toBe(false);
    expect(appliesToProject({ projects: [] }, 'src/Api')).toBe(false);
  });
});

describe('package.json declaration', () => {
  /** The `effectiveConfig.layers.custom` contribution from `package.json`. */
  const declared = JSON.parse(readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')).contributes.configuration.properties[
    'effectiveConfig.layers.custom'
  ];

  /**
   * Validates the declared schema against the parser. Expected: an array defaulting to `[]` with
   * `resource` scope; items require `path`; the format enum equals {@link CUSTOM_LAYER_FORMATS}; the
   * priority pattern accepts what the parser accepts and rejects what it rejects.
   */
  it('declares a schema that agrees with the parser', () => {
    expect(declared.type).toBe('array');
    expect(declared.default).toEqual([]);
    expect(declared.scope).toBe('resource');
    expect(declared.items.required).toEqual(['path']);
    expect(declared.items.additionalProperties).toBe(false);
    expect(declared.items.properties.format.enum).toEqual([...CUSTOM_LAYER_FORMATS]);
    const pattern = new RegExp(declared.items.properties.priority.pattern);
    for (const ok of ['highest', 'lowest', 'after:json', 'before:envOs', 'HIGHEST']) {
      expect(pattern.test(ok), ok).toBe(true);
      expect(parseCustomLayerSettings([{ path: 'a.json', priority: ok }]).diagnostics, ok).toEqual([]);
    }
    for (const bad of ['middle', 'after:', 'before', 'after:a b']) {
      expect(pattern.test(bad), bad).toBe(false);
      expect(parseCustomLayerSettings([{ path: 'a.json', priority: bad }]).diagnostics, bad).toHaveLength(1);
    }
  });
});
