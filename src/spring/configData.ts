/**
 * Loads Spring Boot 2.4+ config data (`application` and `bootstrap` files) into engine layers.
 *
 * Ordering follows spring-boot `main`, package `org.springframework.boot.context.config`:
 * - `ConfigDataEnvironment.DEFAULT_SEARCH_LOCATIONS` has two location groups, `classpath:/;classpath:/config/` and
 *   `file:./;file:./config/;file:./config/*` (a later group is read first, so it wins);
 * - `StandardConfigDataLocationResolver` lists `.properties` above `.yml` above `.yaml` in one folder, loops profiles
 *   outside and locations inside, and wildcard folders in sorted order, later entries winning (`ConfigDataImporter.load`
 *   walks candidates from last to first);
 * - `ConfigDataEnvironmentContributor.moveProfileSpecific` moves the profile-specific files of a group behind its
 *   non-profile files; documents gated by `spring.config.activate.on-profile` stay where their file is.
 */
import * as path from 'node:path';
import type { Diagnostic, Layer, LayerEntry, SourceLocation } from '../engine/types';
import type { FileSystem } from '../sources/fileSystem';
import { parseYamlLayer } from '../sources/yamlLayer';
import { CLASSPATH_ROOT, CONFIG_EXTENSIONS as EXTENSIONS, CONFIG_FOLDER, CONFIG_NAMES as NAMES, PROFILE_CONFIG_FILE } from './locations';
import { matchesProfiles, parseProfileList, resolveProfiles } from './profiles';
import { parseProperties } from './properties';
import { canonicalKey, INDEX_PATTERN, parsePropertyName, yamlKeyToSegments, type SpringKeyRegistry } from './springKeys';
import { unsimulatedPropertyKey } from './unsimulated';

/** Inputs of {@link loadConfigData}. */
export interface ConfigDataOptions {
  /** File system to read from. */
  fs: FileSystem;
  /** Project directory; the classpath root is `<projectDir>/src/main/resources`. */
  projectDir: string;
  /** Directory of the `file:./` locations; the project directory unless the launch configuration sets `cwd`. */
  workingDir: string;
  /** Hands out display keys; keys are registered in layer order, lowest first. */
  registry: SpringKeyRegistry;
  /**
   * `spring.profiles.include` profiles from the sources above the config files (command line, system
   * properties, environment), highest priority first. Spring adds the includes of every source
   * (`ConfigDataEnvironment.getIncludedProfiles`), so they come before the files' own includes.
   */
  externalIncludes?: string[];
}

/** Result of {@link loadConfigData}. */
export interface ConfigDataResult {
  /** Bootstrap layers, then application layers, lowest priority first. */
  layers: Layer[];
  /** The final active profiles. */
  active: string[];
  /** Problems and notes; messages never quote values. */
  diagnostics: Diagnostic[];
  /** Every candidate file for these profiles, existing or not. */
  watchPaths: string[];
  /** Display names of the unsimulated keys already noted in {@link diagnostics}, one note per key. */
  notedKeys: string[];
}

/** Canonical key of the profile gate of a document. */
const ON_PROFILE = 'spring:config:activate:onprofile';

/** Profile-selection keys (canonical key, display name), invalid in profile-specific documents. */
const PROFILE_KEYS: ReadonlyArray<readonly [string, string]> = [
  ['spring:profiles:active', 'spring.profiles.active'],
  ['spring:profiles:include', 'spring.profiles.include'],
  ['spring:profiles:default', 'spring.profiles.default'],
];

/** One property of a document, before key registration. */
interface RawEntry {
  /** Raw key segments. */
  segments: string[];
  /** Value as written; `null` for a section without a direct value. */
  value: string | null;
  /** Where the value is written. */
  location?: SourceLocation;
}

/** One document of one config file. */
interface ConfigDoc {
  /** Absolute path of the file. */
  abs: string;
  /** Path relative to the project, with `/` separators. */
  rel: string;
  /** 0-based position within the file. */
  index: number;
  /** Number of documents in the file. */
  count: number;
  /** Properties of the document. */
  entries: RawEntry[];
  /** The `spring.config.activate.on-profile` expression and where it is written, when the document is gated. */
  gate?: { expression: string; location?: SourceLocation };
}

/** One config file parsed. */
interface ParsedFile {
  /** Documents in file order. */
  docs: ConfigDoc[];
  /** Parser diagnostics. */
  diagnostics: Diagnostic[];
}

/** A group of locations that are ordered together; the profile files of the group beat its base files. */
interface LocationGroup {
  /** Directories in the group, lowest priority first. */
  dirs: string[];
}

/** The shared options of {@link describeConfigData}. */
type DescribeOptions = Omit<ConfigDataOptions, 'registry'>;

/**
 * Tells whether a canonical key equals a prefix or is an indexed/nested child of it.
 * @param canonical Canonical key of an entry.
 * @param prefix Canonical prefix.
 * @returns True when equal or below the prefix.
 */
function isUnder(canonical: string, prefix: string): boolean {
  return canonical === prefix || canonical.startsWith(`${prefix}:`);
}

/**
 * Builds the location groups for the project.
 * @param options Directories and file system.
 * @returns The classpath group, then the file group (wildcard folders expanded in sorted order).
 */
async function locationGroups(options: DescribeOptions): Promise<LocationGroup[]> {
  const resources = path.join(options.projectDir, ...CLASSPATH_ROOT);
  const config = path.join(options.workingDir, CONFIG_FOLDER);
  const names = (await options.fs.listDir(config))
    .filter((n) => !/\.(properties|ya?ml|xml)$/i.test(n))
    .sort();
  return [
    { dirs: [resources, path.join(resources, CONFIG_FOLDER)] },
    { dirs: [options.workingDir, config, ...names.map((n) => path.join(config, n))] },
  ];
}

/**
 * Lists the candidate files of one location group for a config name.
 * @param group The group.
 * @param name `application` or `bootstrap`.
 * @param profile Profile of the file names, or undefined for the base files.
 * @returns Absolute paths, lowest priority first.
 */
function candidates(group: LocationGroup, name: string, profile?: string): string[] {
  const base = profile === undefined ? name : `${name}-${profile}`;
  return group.dirs.flatMap((dir) => EXTENSIONS.map((ext) => path.join(dir, `${base}.${ext}`)));
}

/**
 * Parses a config file into documents.
 * @param fs File system.
 * @param projectDir Project directory, for relative labels.
 * @param abs Absolute file path.
 * @returns The parsed file, or undefined when it does not exist.
 */
async function readConfigFile(fs: FileSystem, projectDir: string, abs: string): Promise<ParsedFile | undefined> {
  const text = await fs.readFile(abs);
  if (text === undefined) return undefined;
  const rel = path.relative(projectDir, abs).replace(/\\/g, '/');
  let documents: RawEntry[][];
  let diagnostics: Diagnostic[];
  if (abs.toLowerCase().endsWith('.properties')) {
    const parsed = parseProperties(text, abs);
    documents = parsed.documents.map((doc) => doc.map((p) => ({ segments: parsePropertyName(p.name), value: p.value, location: p.location })));
    diagnostics = parsed.diagnostics;
  } else {
    const parsed = parseYamlLayer(text, abs);
    documents = parsed.documents.map((doc) => doc.map((e) => ({ segments: yamlKeyToSegments(e.key), value: e.value, location: e.location })));
    diagnostics = parsed.diagnostics;
  }
  const docs = documents.map((entries, index): ConfigDoc => {
    const gateEntry = entries.find((e) => canonicalKey(e.segments) === ON_PROFILE);
    return {
      abs,
      rel,
      index,
      count: documents.length,
      entries,
      gate: gateEntry === undefined ? undefined : { expression: gateEntry.value ?? '', location: gateEntry.location },
    };
  });
  return { docs, diagnostics };
}

/**
 * Collects a list-valued property from ungated base documents, later documents overriding earlier ones.
 * @param merged Entries by canonical key, later documents winning.
 * @param prefix Canonical key of the property.
 * @returns The profile names in order (scalar comma list, or indexed items by index).
 */
function listValue(merged: Map<string, RawEntry>, prefix: string): string[] {
  const out: string[] = [];
  const scalar = merged.get(prefix);
  if (scalar?.value) out.push(...parseProfileList(scalar.value));
  const indexed = [...merged.entries()]
    .map(([key, e]) => ({ key, e, n: INDEX_PATTERN.test(key.slice(prefix.length + 1)) ? Number(key.slice(prefix.length + 1)) : -1 }))
    .filter(({ key, n }) => key.startsWith(`${prefix}:`) && n >= 0)
    .sort((a, b) => a.n - b.n);
  for (const { e } of indexed) out.push(...parseProfileList(e.value ?? ''));
  return out;
}

/**
 * Merges the entries of documents into a map by canonical key, later documents winning.
 * @param docs Documents, lowest priority first.
 * @returns Entries by canonical key.
 */
function mergeEntries(docs: readonly ConfigDoc[]): Map<string, RawEntry> {
  const merged = new Map<string, RawEntry>();
  for (const doc of docs) {
    for (const e of doc.entries) merged.set(canonicalKey(e.segments), e);
  }
  return merged;
}

/**
 * Reads `spring.profiles.group.<name>` definitions.
 * @param merged Merged entries of the ungated base documents.
 * @returns Group members by group name (raw spelling).
 */
function groupsOf(merged: Map<string, RawEntry>): Record<string, string[]> {
  const byName = new Map<string, Array<{ n: number; items: string[] }>>();
  for (const [canonical, e] of merged) {
    if (!canonical.startsWith('spring:profiles:group:')) continue;
    const rest = e.segments.slice(3);
    const last = rest[rest.length - 1];
    const indexed = rest.length > 1 && INDEX_PATTERN.test(last);
    const name = (indexed ? rest.slice(0, -1) : rest).join('.');
    const list = byName.get(name) ?? [];
    list.push({ n: indexed ? Number(last) : -1, items: parseProfileList(e.value ?? '') });
    byName.set(name, list);
  }
  const groups: Record<string, string[]> = Object.create(null) as Record<string, string[]>;
  for (const [name, parts] of byName) groups[name] = parts.sort((a, b) => a.n - b.n).flatMap((p) => p.items);
  return groups;
}

/**
 * Loads the config data layers for the selected profiles.
 * Phase 1 reads every non-profile file and, from ungated documents, collects `spring.profiles.include`, groups and
 * `spring.profiles.default`; phase 2 reads the profile files of the resulting active profiles and orders all documents.
 * @param options File system, directories and key registry.
 * @param selected Selected profiles (already parsed; may be empty).
 * @returns Layers lowest priority first, active profiles, diagnostics and watch paths.
 */
export async function loadConfigData(options: ConfigDataOptions, selected: string[]): Promise<ConfigDataResult> {
  const { fs, projectDir, registry } = options;
  const diagnostics: Diagnostic[] = [];
  const groups = await locationGroups(options);
  const files = new Map<string, ParsedFile | undefined>();
  const watch = new Set<string>();
  /**
   * Reads and parses a config file once, recording it as watched and collecting its diagnostics.
   * @param abs Absolute file path.
   * @returns The parsed file, or undefined when it does not exist.
   */
  const read = async (abs: string): Promise<ParsedFile | undefined> => {
    watch.add(abs);
    if (!files.has(abs)) {
      const parsed = await readConfigFile(fs, projectDir, abs);
      files.set(abs, parsed);
      if (parsed) diagnostics.push(...parsed.diagnostics);
    }
    return files.get(abs);
  };

  // Phase 1: base files.
  const baseDocs = new Map<string, ConfigDoc[]>();
  for (const name of NAMES) {
    const docs: ConfigDoc[] = [];
    for (const group of groups) {
      for (const abs of candidates(group, name)) docs.push(...((await read(abs))?.docs ?? []));
    }
    baseDocs.set(name, docs);
  }
  const ungated = (baseDocs.get('application') ?? []).filter((d) => d.gate === undefined);
  const merged = mergeEntries(ungated);
  const defaults = listValue(merged, 'spring:profiles:default');
  const resolved = resolveProfiles({
    selected,
    includes: [
      ...(options.externalIncludes ?? []),
      // One contributor per document, highest priority (latest) first.
      ...[...ungated].reverse().flatMap((doc) => listValue(mergeEntries([doc]), 'spring:profiles:include')),
    ],
    groups: groupsOf(merged),
    defaultProfiles: defaults.length > 0 ? defaults : ['default'],
  });
  const active = resolved.active;
  diagnostics.push(...resolved.diagnostics);

  // Phase 2: order all documents, lowest priority first.
  const layers: Layer[] = [];
  const noted = new Set<string>();
  for (const name of NAMES) {
    for (const group of groups) {
      const slots: Array<{ abs: string; profileSpecific: boolean }> = candidates(group, name).map((abs) => ({ abs, profileSpecific: false }));
      for (const profile of active) {
        for (const abs of candidates(group, name, profile)) slots.push({ abs, profileSpecific: true });
      }
      for (const slot of slots) {
        for (const doc of (await read(slot.abs))?.docs ?? []) {
          addDocument(doc, slot.profileSpecific, name === 'bootstrap' ? 'springBootstrap' : 'springConfig');
        }
      }
    }
  }

  /**
   * Turns one document into a layer when it is active and has entries.
   * @param doc The document.
   * @param profileSpecific True when it comes from an `application-{profile}` file.
   * @param kind Layer kind.
   */
  function addDocument(doc: ConfigDoc, profileSpecific: boolean, kind: string): void {
    if (doc.gate !== undefined) {
      const matches = matchesProfiles(doc.gate.expression, active);
      if (matches === undefined) {
        diagnostics.push({ severity: 'warning', message: 'Malformed spring.config.activate.on-profile expression; the document is skipped', location: doc.gate.location });
        return;
      }
      if (!matches) return;
    }
    const restricted = profileSpecific || doc.gate !== undefined;
    const entries: LayerEntry[] = [];
    for (const e of doc.entries) {
      const canonical = canonicalKey(e.segments);
      const invalid = restricted ? PROFILE_KEYS.find(([prefix]) => isUnder(canonical, prefix)) : undefined;
      if (invalid !== undefined) {
        diagnostics.push({ severity: 'error', message: `${invalid[1]} is invalid in a profile-specific document and is ignored`, location: e.location });
        continue;
      }
      const unsimulated = unsimulatedPropertyKey(e.segments, true);
      if (unsimulated !== undefined && !noted.has(unsimulated.display)) {
        noted.add(unsimulated.display);
        diagnostics.push({ severity: 'info', message: unsimulated.message, location: e.location });
      }
      entries.push({ key: registry.register(e.segments), value: e.value, location: e.location });
    }
    if (entries.length === 0) return;
    layers.push({
      id: `config:${doc.rel}#${doc.index}`,
      label: doc.count > 1 ? `${doc.rel} (document ${doc.index + 1})` : doc.rel,
      kind,
      filePath: doc.abs,
      sensitive: false,
      entries,
    });
  }

  return { layers, active, diagnostics, watchPaths: [...watch], notedKeys: [...noted] };
}

/**
 * Lists the profiles a project knows and its base `spring.profiles.active`, for the profile picker.
 * @param options File system and directories.
 * @returns Profile names (from file names and single-name `on-profile` values; sorted, plus `default`) and the
 * `spring.profiles.active` of the base documents, when set.
 */
export async function describeConfigData(options: DescribeOptions): Promise<{ profiles: string[]; baseActive?: string }> {
  const groups = await locationGroups(options);
  const profiles = new Set<string>(['default']);
  const base: ConfigDoc[] = [];
  /** Documents of profile-specific files; only their `on-profile` names are read. */
  const gated: ConfigDoc[] = [];
  for (const group of groups) {
    for (const dir of group.dirs) {
      for (const file of await options.fs.listDir(dir)) {
        const m = PROFILE_CONFIG_FILE.exec(file);
        if (m) {
          profiles.add(m[1]);
          gated.push(...((await readConfigFile(options.fs, options.projectDir, path.join(dir, file)))?.docs ?? []));
        }
      }
    }
    for (const name of NAMES) {
      for (const abs of candidates(group, name)) base.push(...((await readConfigFile(options.fs, options.projectDir, abs))?.docs ?? []));
    }
  }
  for (const doc of [...base, ...gated]) {
    const expression = doc.gate?.expression.trim();
    if (expression && /^[^\s!&|(),]+$/.test(expression)) profiles.add(expression);
  }
  const active = listValue(mergeEntries(base.filter((d) => d.gate === undefined && path.basename(d.abs).startsWith('application'))), 'spring:profiles:active');
  const result: { profiles: string[]; baseActive?: string } = { profiles: [...profiles].sort() };
  if (active.length > 0) result.baseActive = active.join(',');
  return result;
}
