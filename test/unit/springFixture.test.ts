import { describe, it, expect, beforeAll } from 'vitest';
import * as path from 'node:path';
import { mergeLayers } from '../../src/engine/merge';
import type { MergedEntry } from '../../src/engine/types';
import type { ProjectInfo } from '../../src/provider';
import { DEFAULT_MASK_PATTERNS } from '../../src/settings';
import { nodeFileSystem } from '../../src/sources/fileSystem';
import { SpringProvider } from '../../src/spring/springProvider';

/** Directory of the real `SpringApp` fixture. */
const DIR = path.resolve(__dirname, '../fixtures/SpringApp');

/** The fixture project, as discovery would report it. */
const PROJECT: ProjectInfo = { id: path.join(DIR, 'pom.xml'), name: 'spring-app', dir: DIR, projectFile: path.join(DIR, 'pom.xml'), kind: 'spring' };

/**
 * Validates the real `SpringApp` fixture against `test/fixtures/SpringApp/EXPECTED.md`: profile `dev`
 * (group member `db`, plus the included `cache`), the `SpringApp (launch)` configuration of
 * `test/fixtures/.vscode/launch.json`, OS env `SPRING_APP_GREETING` and `MYAPP_FIRSTNAME`. Expected: every value
 * and winning layer label listed there.
 */
describe('SpringApp fixture', () => {
  let byKey: Map<string, MergedEntry>;
  /** The "Active profiles" note of the build. */
  let active: string | undefined;

  beforeAll(async () => {
    const provider = new SpringProvider({
      fs: nodeFileSystem,
      osEnv: { SPRING_APP_GREETING: 'from-env', MYAPP_FIRSTNAME: 'env-first' },
      workspaceFolder: path.resolve(__dirname, '../fixtures'),
    });
    const build = await provider.buildLayers(PROJECT, { profile: 'SpringApp (launch)', environment: 'dev' });
    active = build.diagnostics.find((d) => d.message.startsWith('Active profiles:'))?.message;
    byKey = new Map(mergeLayers(build.layers, [...DEFAULT_MASK_PATTERNS]).map((e) => [e.key, e]));
  });

  /** Expected rows: key, value and the label of the winning layer (engine keys join segments with `:`, so the lookup converts `.`). */
  const rows: Array<[string, string, string]> = [
    ['server.port', '8081', 'src/main/resources/application.yml (document 2)'],
    ['feature.flag', 'file-config', 'config/application.yml'],
    ['feature.tier', 'props', 'src/main/resources/application.properties'],
    ['db.pool', '10', 'src/main/resources/application-db.properties'],
    ['my-app.first-name', 'env-first', 'Environment (OS)'],
    ['spring.app.greeting', 'from-env', 'Environment (OS)'],
    ['my-app.banner', 'spring-app-banner', 'src/main/resources/application.yml (document 1)'],
    ['config.origin', 'file-config', 'config/application.yml'],
    ['bootstrap.only', 'from-bootstrap', 'src/main/resources/bootstrap.yml'],
    ['spring.application.name', 'spring-app', 'src/main/resources/application.yml (document 1)'],
    ['cache.ttl', '60', 'src/main/resources/application-cache.properties'],
    ['launch.mode', 'cli', 'Command line (SpringApp (launch))'],
    ['launch.envonly', 'from-env', 'Environment (launch.json: SpringApp (launch))'],
  ];

  /**
   * Validates one EXPECTED.md row. Expected: the merged entry has the documented value and, where
   * listed, the documented winning layer.
   */
  it.each(rows)('%s resolves to %s', (key, value, label) => {
    const entry = byKey.get(key.replace(/\./g, ':'));
    expect(entry, `key ${key} present`).toBeDefined();
    expect(entry!.value).toBe(value);
    expect(entry!.winner.layerLabel.replace(/\\/g, '/')).toBe(label);
  });

  /**
   * Validates the active profile list. Expected: the `spring.profiles.include` of the base document comes
   * before the selected profile and its group member, so `cache, dev, db`.
   */
  it('lists the included profile before the selected one', () => {
    expect(active).toBe('Active profiles: cache, dev, db');
  });

  /**
   * Validates the launch layers of `launch.mode`. Expected: the command line wins and the system property
   * and the configuration's env value are listed as overridden, lowest first.
   */
  it('stacks launch.mode across env, system properties and command line', () => {
    expect(byKey.get('launch:mode')!.overridden.map((c) => c.value)).toEqual(['env', 'sys']);
  });
});
