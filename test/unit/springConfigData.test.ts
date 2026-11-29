import { describe, it, expect } from 'vitest';
import { describeConfigData, loadConfigData, type ConfigDataResult } from '../../src/spring/configData';
import { SpringKeyRegistry } from '../../src/spring/springKeys';
import { memoryFs } from './support/memoryFs';

/** Resource directory of the classpath location, as in a Maven/Gradle project rooted at `/p`. */
const R = 'src/main/resources';

/**
 * Runs the loader over an in-memory project rooted at `/p`.
 * @param files File contents keyed by path relative to `/p`.
 * @param selected Selected profiles.
 * @param listDirs Whether the fake file system lists subdirectories (needed for `config/*` locations).
 * @returns The loader result.
 */
async function load(files: Record<string, string>, selected: string[] = [], listDirs = false): Promise<ConfigDataResult> {
  const abs = Object.fromEntries(Object.entries(files).map(([p, text]) => [`/p/${p}`, text]));
  return loadConfigData({ fs: memoryFs(abs, { listDirs }), projectDir: '/p', workingDir: '/p', registry: new SpringKeyRegistry() }, selected);
}

/**
 * Lists layer labels in order, lowest priority first.
 * @param r The loader result.
 * @returns The labels.
 */
const labels = (r: ConfigDataResult): string[] => r.layers.map((l) => l.label);

/**
 * Validates the order of config data layers against Spring Boot's default config data order. Sources, checked
 * against spring-boot `main` (core/spring-boot/src/main/java/org/springframework/boot/context/config/):
 * - ConfigDataEnvironment.DEFAULT_SEARCH_LOCATIONS: two groups, `optional:classpath:/;optional:classpath:/config/`
 *   and `optional:file:./;optional:file:./config/;optional:file:./config/*` (with a trailing slash), registered from
 *   the last group to the first, so the file group sits first in the root's child list and is read first, i.e. wins.
 * - StandardConfigDataLocationResolver: `getReferencesForConfigName` uses `addFirst` over the loaders
 *   (properties, then yaml), `getProfileSpecificReferences` loops profiles outside and locations inside, and
 *   `ConfigDataImporter.load` walks candidates from last to first, so later entries win.
 * - ConfigDataEnvironmentContributor.moveProfileSpecific: profile-specific resources go to the AFTER_PROFILE_ACTIVATION
 *   children of their location group, and the contributor iterator visits those before the BEFORE_PROFILE_ACTIVATION
 *   children, so within one group every profile-specific file beats every non-profile file.
 */
describe('loadConfigData layer order', () => {
  /**
   * Validates the six base locations. Expected: classpath, classpath config, then file locations with the
   * `config/*` subdirectories in sorted order, lowest priority first.
   */
  it('orders the base files by location', async () => {
    const r = await load(
      {
        [`${R}/application.yml`]: 'a: 1',
        [`${R}/config/application.yml`]: 'a: 2',
        'application.yml': 'a: 3',
        'config/application.yml': 'a: 4',
        'config/b/application.yml': 'a: 6',
        'config/a/application.yml': 'a: 5',
      },
      [],
      true,
    );
    expect(labels(r)).toEqual([
      `${R}/application.yml`,
      `${R}/config/application.yml`,
      'application.yml',
      'config/application.yml',
      'config/a/application.yml',
      'config/b/application.yml',
    ]);
    expect(r.layers.every((l) => l.kind === 'springConfig' && !l.sensitive)).toBe(true);
  });

  /**
   * Validates extension precedence in one folder. Expected: `.yaml` lowest, then `.yml`, then `.properties` on top
   * (the resolver's `addFirst` plus the reversed load make the properties loader's file win).
   */
  it('places .properties above .yml above .yaml in the same folder', async () => {
    const r = await load({ [`${R}/application.properties`]: 'a=1', [`${R}/application.yml`]: 'a: 2', [`${R}/application.yaml`]: 'a: 3' });
    expect(labels(r)).toEqual([`${R}/application.yaml`, `${R}/application.yml`, `${R}/application.properties`]);
  });

  /**
   * Validates multi-profile ordering. Expected: within each location group the base files come first, then the
   * profile files by profile order, and the file group sits above the whole classpath group; bootstrap layers
   * come before every application layer in the same pattern.
   */
  it('orders profile files per location group and puts bootstrap first', async () => {
    const r = await load(
      {
        [`${R}/application.yml`]: 'a: 1',
        [`${R}/application-dev.yml`]: 'a: 2',
        [`${R}/application-local.yml`]: 'a: 3',
        'application.yml': 'a: 4',
        'application-dev.yml': 'a: 5',
        'application-local.yml': 'a: 6',
        [`${R}/bootstrap.yml`]: 'b: 1',
        [`${R}/bootstrap-dev.yml`]: 'b: 2',
        'bootstrap.yml': 'b: 3',
      },
      ['dev', 'local'],
    );
    expect(labels(r)).toEqual([
      `${R}/bootstrap.yml`,
      `${R}/bootstrap-dev.yml`,
      'bootstrap.yml',
      `${R}/application.yml`,
      `${R}/application-dev.yml`,
      `${R}/application-local.yml`,
      'application.yml',
      'application-dev.yml',
      'application-local.yml',
    ]);
    expect(r.layers.slice(0, 3).every((l) => l.kind === 'springBootstrap')).toBe(true);
    expect(r.layers.slice(3).every((l) => l.kind === 'springConfig')).toBe(true);
  });

  /**
   * Validates that the profile files of a group beat the non-profile files of all its locations. Expected: the
   * classpath `config/` base file ranks below the classpath root `-dev` file (spring-boot
   * `ConfigDataEnvironmentContributor.moveProfileSpecific`).
   */
  it('ranks profile files of every location in a group above the group base files', async () => {
    const r = await load({ [`${R}/application-dev.yml`]: 'a: 1', [`${R}/config/application.yml`]: 'a: 2' }, ['dev']);
    expect(labels(r)).toEqual([`${R}/config/application.yml`, `${R}/application-dev.yml`]);
  });

  /**
   * Validates where a profile-gated document ranks. Per spring-boot `ConfigDataEnvironmentContributors.asContributors`,
   * a file's documents become sibling contributors in the location group's BEFORE_PROFILE_ACTIVATION list; only
   * resources found by `resolveProfileSpecific` (the `application-{profile}.*` files) are moved to
   * AFTER_PROFILE_ACTIVATION by `ConfigDataEnvironmentContributor.moveProfileSpecific`. A document with
   * `spring.config.activate.on-profile` is therefore not moved: it keeps its document position, above document 1 and
   * below every `application-dev.yml` of its group. Expected: document 2 right after document 1, below the dev file.
   */
  it('keeps a gated document at its file position, below application-{profile} files', async () => {
    const r = await load(
      {
        [`${R}/application.yml`]: 'a: 1\n---\nspring.config.activate.on-profile: dev\na: 2\n---\nspring.config.activate.on-profile: qa\na: 3',
        [`${R}/application-dev.yml`]: 'a: 4',
      },
      ['dev'],
    );
    expect(labels(r)).toEqual([`${R}/application.yml (document 1)`, `${R}/application.yml (document 2)`, `${R}/application-dev.yml`]);
    expect(r.layers[1].id).toBe(`config:${R}/application.yml#1`);
  });

  /**
   * Validates that gated documents of a file stay ordered by position, not by profile order. Expected: with active
   * `dev,qa`, the document gated on `qa` written before the one gated on `dev` ranks lower.
   */
  it('orders several gated documents by document position', async () => {
    const r = await load(
      {
        [`${R}/application.yml`]: 'spring.config.activate.on-profile: qa\na: 1\n---\nspring.config.activate.on-profile: dev\na: 2',
      },
      ['dev', 'qa'],
    );
    expect(r.layers.map((l) => l.id)).toEqual([`config:${R}/application.yml#0`, `config:${R}/application.yml#1`]);
    expect(r.layers.map((l) => l.entries.find((e) => e.key.endsWith('a'))?.value)).toEqual(['1', '2']);
  });

  /**
   * Validates that a gated document with a matching expression in a file group beats the classpath group only
   * through the group order. Expected: a gated document in the classpath file is below a plain file-group base.
   */
  it('keeps the file group above gated classpath documents', async () => {
    const r = await load({
      [`${R}/application.yml`]: 'spring.config.activate.on-profile: dev\na: 1',
      'application.yml': 'a: 2',
    }, ['dev']);
    expect(labels(r)).toEqual([`${R}/application.yml`, 'application.yml']);
  });

  /**
   * Validates a document that does not match. Expected: no layer for it.
   */
  it('omits a gated document whose expression does not match', async () => {
    const r = await load({ [`${R}/application.yml`]: 'spring.config.activate.on-profile: "dev & !qa"\na: 1' }, ['dev', 'qa']);
    expect(r.layers).toEqual([]);
  });
});

/** Validates key identity across spellings and the diagnostics of loading. */
describe('loadConfigData content', () => {
  /**
   * Validates Review Focus 3. Expected: YAML `spring:\n  datasource.url: a` and properties `spring.datasource.url=b`
   * produce the same entry key in their two layers, and the `.properties` layer is the later one.
   */
  it('gives one key to the same property written two ways', async () => {
    const r = await load({ [`${R}/application.yml`]: 'spring:\n  datasource.url: a', [`${R}/application.properties`]: 'spring.datasource.url=b' });
    expect(r.layers).toHaveLength(2);
    expect(r.layers[0].entries[0].key).toBe('spring:datasource:url');
    expect(r.layers[1].entries[0].key).toBe('spring:datasource:url');
    expect(r.layers[1].entries[0].value).toBe('b');
  });

  /**
   * Validates locations and the display key rule. Expected: entry locations point into the file and the first
   * spelling in layer order is the display key for later spellings.
   */
  it('keeps source locations and the first display spelling', async () => {
    const r = await load({ [`${R}/application.yml`]: 'my-app:\n  first-name: a', [`${R}/application.properties`]: '\nmyApp.firstName=b' });
    expect(r.layers[1].entries[0].key).toBe('my-app:first-name');
    expect(r.layers[1].entries[0].location).toMatchObject({ line: 1, column: 16 });
    expect(r.layers[1].entries[0].location?.filePath.replace(/\\/g, '/')).toBe(`/p/${R}/application.properties`);
  });

  /**
   * Validates Review Focus 4. Expected: invalid YAML in `application-dev.yml` gives one error diagnostic and the
   * other layers are still built.
   */
  it('reports a broken file as an error and keeps the other layers', async () => {
    const r = await load({ [`${R}/application.yml`]: 'a: 1', [`${R}/application-dev.yml`]: 'a: [1, 2\nb: {', 'application.properties': 'c=3' }, ['dev']);
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(1);
    expect(labels(r)).toEqual([`${R}/application.yml`, 'application.properties']);
  });

  /**
   * Validates that a layer's label counts documents only for multi-document files and that documents without
   * entries produce no layer. Expected: a single-document file has a bare label, an empty second document is skipped.
   */
  it('skips documents without entries', async () => {
    const r = await load({ [`${R}/application.yml`]: 'a: 1\n---\n' });
    expect(labels(r)).toEqual([`${R}/application.yml (document 1)`]);
  });

  /**
   * Validates `.properties` multi-document files. Expected: `#---` starts document 2, labelled accordingly.
   */
  it('splits properties files on #--- dividers', async () => {
    const r = await load({ [`${R}/application.properties`]: 'a=1\n#---\nb=2' });
    expect(labels(r)).toEqual([`${R}/application.properties (document 1)`, `${R}/application.properties (document 2)`]);
  });

  /**
   * Validates `spring.profiles.include` and groups in base documents. Expected: the included profile is active and
   * its file loaded; the group member of a selected profile is active and its file loaded; the info line lists them.
   */
  it('expands includes and groups from base documents', async () => {
    const r = await load(
      {
        [`${R}/application.yml`]: 'spring:\n  profiles:\n    include: common\n    group:\n      dev: [db, cache]',
        [`${R}/application-common.yml`]: 'c: 1',
        [`${R}/application-db.yml`]: 'd: 1',
      },
      ['dev'],
    );
    expect(r.active).toEqual(['common', 'dev', 'db', 'cache']);
    expect(labels(r)).toEqual([`${R}/application.yml`, `${R}/application-common.yml`, `${R}/application-db.yml`]);
    expect(r.diagnostics.some((d) => d.severity === 'info' && d.message === 'Active profiles: common, dev, db, cache')).toBe(true);
  });

  /**
   * Validates `spring.profiles.default`. Expected: with no selection the default profile's file is loaded.
   */
  it('uses spring.profiles.default when nothing is selected', async () => {
    const r = await load({ [`${R}/application.properties`]: 'spring.profiles.default=local', [`${R}/application-local.properties`]: 'a=1' });
    expect(r.active).toEqual(['local']);
    expect(labels(r)).toEqual([`${R}/application.properties`, `${R}/application-local.properties`]);
  });

  /**
   * Validates that profile-activation keys are invalid in profile-specific documents (spring-boot
   * `InvalidConfigDataPropertyException`). Expected: one error per key at its location, and the keys are ignored.
   */
  it('rejects profile keys in profile-specific and gated documents', async () => {
    const r = await load(
      {
        [`${R}/application-dev.yml`]: 'spring.profiles.active: x\nb: 1',
        [`${R}/application.yml`]: 'a: 1\n---\nspring.config.activate.on-profile: dev\nspring.profiles.include: y',
      },
      ['dev'],
    );
    const errors = r.diagnostics.filter((d) => d.severity === 'error');
    expect(errors).toHaveLength(2);
    expect(errors[0].location?.line).toBeDefined();
    expect(r.active).toEqual(['dev']);
    const keys = r.layers.flatMap((l) => l.entries.map((e) => e.key));
    expect(keys).not.toContain('spring:profiles:active');
    expect(keys).not.toContain('spring:profiles:include');
  });

  /**
   * Validates the not-simulated notices. Expected: one info diagnostic for each of `spring.config.import`,
   * `.location`, `.additional-location` and `.name`, none quoting a value.
   */
  it('notes spring.config.* keys as not simulated', async () => {
    const r = await load({
      [`${R}/application.properties`]:
        'spring.config.import=optional:file:./x.yml\nspring.config.location=secret1\nspring.config.additional-location=secret2\nspring.config.name=secret3',
    });
    const infos = r.diagnostics.filter((d) => d.severity === 'info' && /not simulated/i.test(d.message));
    expect(infos).toHaveLength(4);
    expect(infos.some((d) => /secret/.test(d.message))).toBe(false);
  });

  /**
   * Validates the legacy `spring.profiles` document key (before Spring Boot 2.4) and de-duplication. Expected:
   * it is noted once even when set in two documents, `spring.config.import` set in two documents is noted once,
   * and `spring.profiles.active` is not flagged.
   */
  it('notes the legacy spring.profiles key and each key only once', async () => {
    const r = await load({
      [`${R}/application.yml`]: 'spring.profiles: dev\nspring.config.import: a\nspring.profiles.active: x\n---\nspring:\n  profiles:\n    - qa\n  config:\n    import: b\n',
    });
    const infos = r.diagnostics.filter((d) => d.severity === 'info' && /not simulated/i.test(d.message)).map((d) => d.message.split(' ')[0]);
    expect(infos.sort()).toEqual(['spring.config.import', 'spring.profiles']);
  });

  /**
   * Validates that includes of several documents add up. Source: spring-boot `ConfigDataEnvironment.getIncludedProfiles`
   * binds `spring.profiles.include` per contributor and does `result.addAll` into a `LinkedHashSet`, visiting
   * contributors in priority order (highest first). Expected: a later (higher priority) document's include is
   * listed before an earlier one's, and both are active.
   */
  it('adds includes of every ungated document, later documents first', async () => {
    const r = await load({ [`${R}/application.yml`]: 'spring.profiles.include: a\n---\nspring.profiles.include: b\n' });
    expect(r.active).toEqual(['b', 'a']);
  });

  /**
   * Validates watch paths. Expected: a missing profile file for the active profile is listed, as are the base files.
   */
  it('lists missing candidate files in watchPaths', async () => {
    const r = await load({ [`${R}/application.yml`]: 'a: 1' }, ['dev']);
    const w = r.watchPaths.map((p) => p.replace(/\\/g, '/'));
    expect(w).toContain(`/p/${R}/application-dev.properties`);
    expect(w).toContain(`/p/${R}/application.yml`);
    expect(w).toContain('/p/config/application-dev.yaml');
    expect(w).toContain(`/p/${R}/bootstrap-dev.yml`);
  });
});

/** Validates that a profile name can never select a file outside the config locations. */
describe('loadConfigData profile name safety', () => {
  /**
   * Selecting `../../secret` must not read `secret.properties` next to the config files (the path a naive
   * `application-${profile}.properties` join would normalize to). Expected: no layer from that file, it is
   * not watched, and an `invalid profile name` warning is reported without quoting the name.
   */
  it('does not read files for a traversal profile name', async () => {
    const r = await load({ [`${R}/application.properties`]: 'a=1\n', [`${R}/secret.properties`]: 'leak=1\n' }, ['../../secret']);
    expect(r.layers.flatMap((l) => l.entries.map((e) => e.value))).toEqual(['1']);
    expect(r.watchPaths.some((w) => w.includes('secret'))).toBe(false);
    const warning = r.diagnostics.find((d) => d.severity === 'warning');
    expect(warning?.message).toMatch(/invalid profile name/i);
    expect(warning?.message).not.toContain('secret');
  });
});

/** Validates the profile discovery used by the picker. */
describe('describeConfigData', () => {
  /**
   * Validates discovery. Expected: profile names from file names and single-name on-profile values, sorted, plus
   * `default`; and `baseActive` from a base document's `spring.profiles.active`.
   */
  it('lists profiles from file names and on-profile values and returns baseActive', async () => {
    const files = {
      [`/p/${R}/application.yml`]: 'spring.profiles.active: local\n---\nspring.config.activate.on-profile: common\nx: 1\n---\nspring.config.activate.on-profile: "a | b"\ny: 1',
      [`/p/${R}/application-dev.yml`]: 'a: 1',
      '/p/application-local.properties': 'a=1',
    };
    const d = await describeConfigData({ fs: memoryFs(files), projectDir: '/p', workingDir: '/p' });
    expect(d.profiles).toEqual(['common', 'default', 'dev', 'local']);
    expect(d.baseActive).toBe('local');
  });

  /**
   * Validates on-profile values inside profile files. Expected: a single-name `on-profile` in a document of
   * `application-dev.yml` or `bootstrap-qa.properties` is listed too, a multi-name expression is not, and
   * such a document does not set `baseActive`.
   */
  it('collects on-profile values from profile-specific files', async () => {
    const files = {
      [`/p/${R}/application-dev.yml`]: 'a: 1\n---\nspring.config.activate.on-profile: cloud\nb: 1\n---\nspring.config.activate.on-profile: "x & y"\nspring.profiles.active: nope\nc: 1',
      [`/p/${R}/bootstrap-qa.properties`]: 'a=1\n#---\nspring.config.activate.on-profile=edge\nb=1',
    };
    const d = await describeConfigData({ fs: memoryFs(files), projectDir: '/p', workingDir: '/p' });
    expect(d.profiles).toEqual(['cloud', 'default', 'dev', 'edge', 'qa']);
    expect(d.baseActive).toBeUndefined();
  });

  /**
   * Validates a project without configuration. Expected: only `default` and no baseActive.
   */
  it('returns only default for an empty project', async () => {
    const d = await describeConfigData({ fs: memoryFs({}), projectDir: '/p', workingDir: '/p' });
    expect(d).toEqual({ profiles: ['default'] });
  });
});
