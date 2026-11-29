# Spring Boot Configuration Support Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. In this run each task is a GitHub sub-issue of #8, built test-first with the `tdd` skill in its own worktree off `feat/spring-boot-config-support`.

**Goal:** A `[Spring]` ecosystem that shows the effective Spring Boot 2.4+ configuration for the chosen active profiles and `launch.json` Java configuration, with the override chain for every property.

**Architecture:** Everything Spring-specific lives in `src/spring/`. The Spring code turns each source (properties/YAML documents, OS env, launch config) into engine layers whose keys are already relaxed-bound to one display key per property, so the merge engine is unchanged. One optional `keyStyle` field on `ProjectDescription` makes copy and env export produce `spring.datasource.url` / `SPRING_DATASOURCE_URL`.

**Tech Stack:** TypeScript (strict), VS Code extension API, `yaml` (via `src/sources/yamlLayer.ts`), `jsonc-parser`, Vitest, `@vscode/test-electron`.

**Spec:** `docs/superpowers/specs/2026-11-29-spring-boot-design.md`. Read it before any task. It decides the behavior, and this plan decides the names and the split.

## Global Constraints

- Spring Boot 2.4+ / 3.x semantics only.
- No diagnostic or label quotes a property's value.
- Placeholder and profile expansion must be bounded and cycle-safe. YAML input goes through `parseYamlLayer` (its limits stay in force).
- Engine merge, tree and masking behavior for .NET, Python, Node and Compose must not change. Existing test files pass unchanged.
- Doc comments (`/** ... */` with `@param` / `@returns`) on every new type, function, method, constant and test (`describe`/`it` get a comment stating what is validated and the expected outcome).
- Unit tests in `test/unit/<name>.test.ts`, using `test/unit/support/memoryFs.ts` for files. The tests use paths like `/p/...`.
- Verification for every task: `npm run lint` and `npm run test:unit` both pass.
- Commits: conventional prefixes (`test:`, `feat:`, `refactor:`, `docs:`), tests committed before the implementation where practical, each ending with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Layer kinds: `springConfig` (application files), `springBootstrap` (bootstrap files), `envOs`, `envProfile` (launch `env`), `envFile` (launch `envFile`), `systemProperties` (launch `vmArgs`), `commandLine` (launch `args`).
- `mergeLabel` is `Simulated — Spring Boot 2.4+ default config data order`.

## Review Focus

1. **CRLF files and BOM.** Line/column provenance must stay right for Windows-saved `.properties` and `.yml`. Pinned in Task 1.
2. **Messy profile lists.** `" dev, ,dev ,local"` must yield `dev, local`, with no empty or duplicate profile and no crash. Pinned in Task 4.
3. **The same property written two ways.** `spring:\n  datasource.url: a` in YAML and `spring.datasource.url=b` in properties are one key, and the later layer wins. Pinned in Task 2 (keys) and Task 8 (layers).
4. **One broken file.** Invalid YAML in `application-dev.yml` gives an error diagnostic, and every other layer is still built. Pinned in Task 8.
5. **Hostile placeholders.** `a=${a}`, `a=${b}` with `b=${a}`, and exponential `${x}${x}` chains end with a diagnostic, not a hang. Pinned in Task 7.

## Task graph

| Task | Depends on |
|------|-----------|
| 1 `.properties` parser | — |
| 2 Spring key mapping | — |
| 3 `keyStyle` host plumbing | — |
| 4 Profile lists, expressions, resolution | — |
| 5 `launch.json` Java configurations | — |
| 6 Project discovery | — |
| 7 Placeholder resolver | — |
| 8 Config data loader and layer order | 1, 2, 4 |
| 9 `SpringProvider` | 2, 3, 5, 7, 8 |
| 10 Ecosystem wiring, fixture, integration test, docs | 6, 9 |

---

### Task 1: `.properties` parser with provenance

**Files:**
- Create: `src/spring/properties.ts`
- Test: `test/unit/springProperties.test.ts`

**Interfaces:**
- Produces:
  ```ts
  /** One property as written: raw name (not split), decoded value, location of the value's first character. */
  export interface RawProperty { name: string; value: string; location: SourceLocation }
  export interface PropertiesParseResult { documents: RawProperty[][]; diagnostics: Diagnostic[] }
  export function parseProperties(text: string, filePath: string): PropertiesParseResult
  ```
  Within one document a repeated name keeps both entries in order (the later one wins on merge). A file without separators is one document.

- [ ] **Step 1: Write the failing tests** in `test/unit/springProperties.test.ts`:
  - `parses key=value, key: value and key value separators`: `'a=1\nb: 2\nc 3\n'` → names `a,b,c`, values `1,2,3`.
  - `records the 0-based location of the value`: `'x.y = hello'` → `location` `{ line: 0, column: 6 }`; for an empty value `'k='` the column is 2.
  - `skips # and ! comments and blank lines`.
  - `joins continuation lines and drops leading whitespace of the next line`: `'k=a\\\n   b'` → `ab`.
  - `decodes escapes`: `'k=\\u0041\\t\\=x'` → `'A\t=x'`; escaped separator in a key `'a\\=b=c'` → name `a=b`, value `c`.
  - `splits documents on #--- and !--- lines`: `'a=1\n#---\nb=2\n!---\nc=3'` → 3 documents.
  - `keeps locations right with CRLF and a BOM` (Review Focus 1): `'﻿a=1\r\nb=22\r\n'` → `b` at `{ line: 1, column: 2 }`, value `22` (no `\r`).
  - `reports a dangling backslash at end of file as a warning without quoting the value`.
- [ ] **Step 2: Run** `npx vitest run test/unit/springProperties.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `parseProperties`.** Follow `java.util.Properties` line rules and Spring Boot's `OriginTrackedPropertiesLoader` (document separators `#---` / `!---` on their own line). Files are read as UTF-8 by `FileSystem`, whereas Spring reads ISO-8859-1. Record that difference and the source in a code comment.
- [ ] **Step 4: Run the tests.** Expected: PASS. Then run `npm run lint`.
- [ ] **Step 5: Commit** (`test: ...` then `feat: add .properties parser with line/column provenance`).

---

### Task 2: Spring key mapping (relaxed binding)

**Files:**
- Create: `src/spring/springKeys.ts`
- Test: `test/unit/springKeys.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function parsePropertyName(name: string): string[]   // Spring syntax → raw segments
  export function yamlKeyToSegments(key: string): string[]    // ':'-joined key from parseYamlLayer → raw segments
  export function canonicalKey(segments: readonly string[]): string // lower-case, '-'/'_' removed per non-index segment, ':'-joined
  export function envVarForms(segments: readonly string[]): string[] // [modern, legacy] upper-case env names
  export function envVarSegments(name: string): string[]      // fallback '_' split
  /** Hands out one display key per canonical key, the first form registered winning. */
  export class SpringKeyRegistry {
    register(segments: readonly string[]): string;            // display key, ':'-joined
    matchEnvVar(name: string): string | undefined;           // display key of a registered key whose env form equals name (case-insensitive)
    envVarKey(name: string): string;                         // matchEnvVar(name) ?? register(envVarSegments(name))
    sharesTopLevel(name: string): boolean;                    // first '_' segment of name equals first segment of a registered key's env form
    lookup(name: string): string | undefined;                // placeholder name (property or env style) → registered display key
  }
  ```

- [ ] **Step 1: Write the failing tests** in `test/unit/springKeys.test.ts`. The `describe('relaxed binding')` block is the spec's dedicated relaxed-binding test set:
  - `parsePropertyName('a.b[0].c')` → `['a','b','0','c']`; `parsePropertyName('map[a.b].x')` → `['map','a.b','x']`; `parsePropertyName('list[10]')` → `['list','10']`.
  - `yamlKeyToSegments('spring:datasource.url')` → `['spring','datasource','url']` (Review Focus 3).
  - `canonicalKey` treats `myApp.firstName`, `my-app.first-name` and `my_app.first_name` as equal: all are `myapp:firstname`.
  - `envVarForms(['my-app','first-name'])` → `['MY_APP_FIRSTNAME','MY_APP_FIRST_NAME']`; `envVarForms(['my','list','0','name'])` includes `'MY_LIST_0_NAME'`; camelCase `['myApp','firstName']` gives the same forms as the dashed key.
  - `envVarSegments('MY_LIST_0_NAME')` → `['my','list','0','name']`.
  - Registry: register `['my-app','first-name']`, then `register(['myApp','firstName'])` returns `my-app:first-name`; `envVarKey('MY_APP_FIRSTNAME')` and `envVarKey('my_app_first_name')` return `my-app:first-name`; `envVarKey('OTHER_THING')` returns `other:thing`; `sharesTopLevel('MY_APP_X')` is true and `sharesTopLevel('PATH')` false; `lookup('my-app.first-name')` and `lookup('MY_APP_FIRSTNAME')` return `my-app:first-name`.
- [ ] **Step 2: Run** `npx vitest run test/unit/springKeys.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, following the spec's *Keys* section and the *Env var to key matching* call. Cite Spring's `ConfigurationPropertyName`, `SystemEnvironmentPropertyMapper` and `DataObjectPropertyName.toDashedForm` in comments.
- [ ] **Step 4: Run the tests and lint.** Expected: PASS.
- [ ] **Step 5: Commit** (`test:` then `feat: add Spring relaxed-binding key mapping`).

---

### Task 3: `keyStyle` host plumbing

**Files:**
- Modify: `src/engine/types.ts`, `src/engine/keys.ts`, `src/engine/export.ts`, `src/provider.ts`, `src/panel/actions.ts`, `src/panel/session.ts`; `src/panel/messages.ts` and webview render code only if the webview shows full key paths
- Test: `test/unit/keyStyle.test.ts` (new; existing test files unchanged)

**Interfaces:**
- Produces:
  ```ts
  // src/engine/types.ts
  export type KeyStyle = 'spring';
  // src/provider.ts — ProjectDescription
  keyStyle?: KeyStyle;
  // src/engine/keys.ts
  export function formatKeyPath(key: string, style?: KeyStyle): string;                  // spring: 'my:list:0:name' → 'my.list[0].name'; else unchanged
  export function formatEnvVarName(key: string, separator: string, style?: KeyStyle): string; // spring: 'my-app:list:0' → 'MY_APP_LIST_0' (upper, '_', dashes removed); else keyToEnvVarName(key, separator)
  // src/engine/export.ts
  toEnvLines(entries, valueOf, separator = '__', style?: KeyStyle)
  // src/panel/actions.ts
  copyText(entries, path, what, revealed, separator = '__', style?: KeyStyle)
  exportText(entries, format, revealAll, separator, style?: KeyStyle)
  ```
  `session.ts` passes `this.description?.keyStyle` to both calls.

- [ ] **Step 1: Write the failing tests** in `test/unit/keyStyle.test.ts`:
  - `formatKeyPath('spring:datasource:url','spring')` → `spring.datasource.url`; `formatKeyPath('my:list:0:name','spring')` → `my.list[0].name`; `formatKeyPath('A:B:0')` → `A:B:0`.
  - `formatEnvVarName('spring:datasource:url','_','spring')` → `SPRING_DATASOURCE_URL`; `formatEnvVarName('my-app:list:0','_','spring')` → `MY_APP_LIST_0`; `formatEnvVarName('A:B','__')` → `A__B`.
  - `copyText` with style `spring` returns `my.list[0].name` for `keyPath` and `MY_LIST_0_NAME` for `envVarName`, for a path with and without an entry.
  - `toEnvLines` with style `spring` writes `SPRING_DATASOURCE_URL=x`.
  - A `PanelSession` test, in the style of `test/unit/panelSession.test.ts`: a provider whose description sets `keyStyle: 'spring'` makes copy produce the dotted path.
- [ ] **Step 2: Run** `npx vitest run test/unit/keyStyle.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement the additive changes.** Without a style, every function behaves byte-for-byte as before.
- [ ] **Step 4: Run** `npm run test:unit` (all existing tests must still pass) **and** `npm run lint`.
- [ ] **Step 5: Commit** (`test:` then `feat: add optional key style for copy and env export`).

---

### Task 4: Profile lists, expressions and resolution

**Files:**
- Create: `src/spring/profiles.ts`
- Test: `test/unit/springProfiles.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function parseProfileList(text: string): string[];   // split ',', trim, drop empties, dedupe keeping first
  /** Profiles.of semantics: a comma list is OR; each item may use !, &, | and parentheses. undefined when invalid. */
  export function matchesProfiles(expression: string, active: readonly string[]): boolean | undefined;
  export interface ProfileInputs {
    selected: string[];                    // from the selection, already parsed
    includes: string[];                    // spring.profiles.include from loaded non-profile documents, in order
    groups: Record<string, string[]>;      // spring.profiles.group.<name> → members
    defaultProfiles: string[];             // spring.profiles.default, else ['default']
  }
  export function resolveProfiles(inputs: ProfileInputs): { active: string[]; diagnostics: Diagnostic[] };
  ```

- [ ] **Step 1: Write the failing tests** in `test/unit/springProfiles.test.ts`. The `describe('multi-profile ordering')` block is the spec's dedicated ordering test set:
  - `parseProfileList(' dev, ,dev ,local')` → `['dev','local']` (Review Focus 2).
  - `matchesProfiles('dev', ['dev'])` true; `'!prod'` with `['dev']` true; `'dev & local'` with `['dev']` false; `'(dev | qa) & !prod'` with `['qa']` true; `'dev,prod'` with `['prod']` true; `'dev &'` → `undefined`.
  - `resolveProfiles` with selected `['dev']` and group `dev: ['db','mq']` → `['dev','db','mq']`; nested groups expand depth-first; a group cycle `a: ['b'], b: ['a']` ends and adds a warning.
  - includes `['common']` with selected `['dev']`: assert the order Spring Boot's `Profiles` class produces, and cite the class in the test comment.
  - empty selected and no includes → `['default']`; `defaultProfiles: ['local']` → `['local']`.
- [ ] **Step 2: Run** `npx vitest run test/unit/springProfiles.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Read Spring Boot's `org.springframework.boot.context.config.Profiles` (`getActivatedProfiles`, `expandProfiles`) and `org.springframework.core.env.ProfilesParser` for the exact include order and the expression grammar. If the include order differs from the spec's "after the profile that loaded them", follow Spring and say so in the commit body.
- [ ] **Step 4: Run the tests and lint.** Expected: PASS.
- [ ] **Step 5: Commit** (`test:` then `feat: add Spring profile expressions and resolution`).

---

### Task 5: `launch.json` Java configurations

**Files:**
- Create: `src/spring/launchJson.ts`
- Test: `test/unit/springLaunchJson.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface JavaLaunchConfig {
    name: string;
    projectName?: string;
    cwd?: string;                          // absolute, variables expanded
    env: Record<string, string>;
    envFile?: string;                      // absolute
    systemProperties: Record<string, string>; // from vmArgs -Dk=v (-Dk → '')
    commandLine: Record<string, string>;      // from args --k=v (--k → '')
  }
  export interface LaunchContext { workspaceFolder: string; osEnv: Record<string, string> }
  export function parseJavaLaunchConfigs(text: string, filePath: string, ctx: LaunchContext): { configs: JavaLaunchConfig[]; diagnostics: Diagnostic[] };
  /** Profiles the configuration sets: args, then vmArgs, then env SPRING_PROFILES_ACTIVE; undefined when none. */
  export function configProfiles(config: JavaLaunchConfig): string | undefined;
  export function configAppliesTo(config: JavaLaunchConfig, project: { name: string; dir: string }): boolean;
  ```

- [ ] **Step 1: Write the failing tests** in `test/unit/springLaunchJson.test.ts`. Use `test/unit/pythonLaunchJson.test.ts` as the style reference.
  - Only `type: "java"` entries with a string `name` are returned, in source order. Comments and trailing commas are allowed.
  - `vmArgs` as a string `'-Dserver.port=9090 -Dflag "-Dq=a b"'` and as an array → `{ 'server.port': '9090', flag: '', q: 'a b' }`. `args` `'--spring.profiles.active=dev --debug'` → `{ 'spring.profiles.active': 'dev', debug: '' }`. Non-`--` args are ignored.
  - `${workspaceFolder}`, `${workspaceFolderBasename}` and `${env:HOME}` are expanded in `cwd`, `env`, `vmArgs`, `args`. A relative `cwd` / `envFile` resolves against the workspace folder.
  - `configProfiles`: args beats vmArgs beats env; none → `undefined`.
  - `configAppliesTo`: matches by `projectName` === name, or by `cwd` === dir (path-normalized, case-insensitive on win32). With neither field → true.
  - Invalid JSON → no configs and one error diagnostic.
- [ ] **Step 2: Run** `npx vitest run test/unit/springLaunchJson.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with `jsonc-parser`. Split arg strings on whitespace, keeping double-quoted runs together.
- [ ] **Step 4: Run the tests and lint.** Expected: PASS.
- [ ] **Step 5: Commit** (`test:` then `feat: read Java launch configurations from launch.json`).

---

### Task 6: Spring project discovery

**Files:**
- Create: `src/spring/projectDiscovery.ts`
- Test: `test/unit/springProjectDiscovery.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const SPRING_KIND = 'spring';
  export const SPRING_MARKER_GLOB = '**/{pom.xml,build.gradle,build.gradle.kts}';
  export const SPRING_EXCLUDE_GLOB = '**/{node_modules,target,build,.gradle,bin,out}/**';
  export function readArtifactId(pomXml: string): string | undefined; // the project's own <artifactId>, not <parent>'s
  export async function findSpringProjects(markerPaths: string[], fs: FileSystem): Promise<ProjectInfo[]>;
  export function ownsSpringFileName(fileName: string): boolean;
  ```
  `ProjectInfo`: `id` = `projectFile` = the build file (`pom.xml` > `build.gradle.kts` > `build.gradle` when several share a directory), `name` = artifactId, else the directory name, `kind` = `spring`. One project per directory, sorted by name.

- [ ] **Step 1: Write the failing tests** in `test/unit/springProjectDiscovery.test.ts`:
  - A directory with `pom.xml` and `src/main/resources/application.yml` → one project named by its artifactId.
  - `build.gradle.kts` with `config/application.properties` → a project named by the directory. A build file with no `application.*`/`bootstrap.*` in the four locations (`src/main/resources/`, `src/main/resources/config/`, `.`, `config/`) → none.
  - Multi-module: parent `pom.xml` without config, plus `api/pom.xml` and `worker/pom.xml` with config → two projects.
  - `readArtifactId` skips `<parent><artifactId>`.
  - `ownsSpringFileName`: true for `application.yml`, `application-dev.properties`, `bootstrap.yaml`, `pom.xml`, `build.gradle.kts`; false for `appsettings.json`, `compose.yaml`.
- [ ] **Step 2: Run** `npx vitest run test/unit/springProjectDiscovery.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Use a regex/XML scan for `artifactId` (no new dependency). `<parent>` blocks are removed before matching.
- [ ] **Step 4: Run the tests and lint.** Expected: PASS.
- [ ] **Step 5: Commit** (`test:` then `feat: discover Spring Boot projects from Maven and Gradle builds`).

---

### Task 7: Placeholder resolver

**Files:**
- Create: `src/spring/placeholders.ts`
- Test: `test/unit/springPlaceholders.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const MAX_PLACEHOLDER_DEPTH = 32;
  export const MAX_PLACEHOLDER_EXPANSIONS = 1000;
  export const MAX_PLACEHOLDER_LENGTH = 100_000;
  export interface PlaceholderLookup { (name: string): { value: string; key: string } | undefined } // key = display key, recorded as a reference
  export interface PlaceholderResult {
    value: string;          // resolved text; unresolvable placeholders left as written
    references: string[];   // display keys read, in first-read order, deduped
    unresolved: string[];   // placeholder names without value or default
    error?: 'cycle' | 'limit';
  }
  export function resolvePlaceholders(value: string, lookup: PlaceholderLookup): PlaceholderResult;
  ```

- [ ] **Step 1: Write the failing tests** in `test/unit/springPlaceholders.test.ts`:
  - `'${a}-x'` with `a=1` → `'1-x'`, references `['a']`.
  - `'${missing:def}'` → `'def'`; `'${missing:${a}}'` → `'1'`; `'${missing:}'` → `''`.
  - The looked-up value is itself resolved: `a='${b}'`, `b='2'` → references `['a','b']`.
  - `'${nope}'` → value `'${nope}'`, unresolved `['nope']`.
  - `'${a'` (unterminated) → left as written, no error.
  - Review Focus 5: `a='${a}'` → error `cycle`; `a='${b}'`, `b='${a}'` → `cycle`; ten levels of `xN='${xN-1}${xN-1}'` → error `limit`, returned within 100 ms.
- [ ] **Step 2: Run** `npx vitest run test/unit/springPlaceholders.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, following Spring's `PropertyPlaceholderHelper` (`${`, `}`, `:` default separator, nested braces counted). `\${` is not treated as an escape.
- [ ] **Step 4: Run the tests and lint.** Expected: PASS.
- [ ] **Step 5: Commit** (`test:` then `feat: add bounded Spring placeholder resolver`).

---

### Task 8: Config data loader and layer order

**Files:**
- Create: `src/spring/configData.ts`
- Modify: `test/unit/support/memoryFs.ts`. Add an optional second parameter `{ listDirs?: boolean }` so `listDir` also returns immediate subdirectory names. The default stays as today.
- Test: `test/unit/springConfigData.test.ts`

**Interfaces:**
- Consumes: `parseProperties` (Task 1); `parseYamlLayer` (`src/sources/yamlLayer.ts`, `documents`); `SpringKeyRegistry`, `parsePropertyName`, `yamlKeyToSegments` (Task 2); `parseProfileList`, `matchesProfiles`, `resolveProfiles` (Task 4).
- Produces:
  ```ts
  export interface ConfigDataOptions {
    fs: FileSystem;
    projectDir: string;   // classpath root is <projectDir>/src/main/resources
    workingDir: string;   // file:./ locations; projectDir unless the launch config sets cwd
    registry: SpringKeyRegistry; // keys are registered in layer order, lowest first
  }
  export interface ConfigDataResult {
    layers: Layer[];      // bootstrap then application, lowest priority first
    active: string[];     // final active profiles
    diagnostics: Diagnostic[];
    watchPaths: string[]; // every candidate file for these profiles, existing or not
  }
  export async function loadConfigData(options: ConfigDataOptions, selected: string[]): Promise<ConfigDataResult>;
  /** For describe(): profile names from file names and single-name on-profile values (sorted, plus 'default'), and spring.profiles.active from base ungated documents. */
  export async function describeConfigData(options: Omit<ConfigDataOptions, 'registry'>): Promise<{ profiles: string[]; baseActive?: string }>;
  ```
  Layer: `id` `config:<relative path>#<document index>`, `label` = relative path (forward slashes) plus ` (document N)` when the file has more than one document, `kind` `springConfig` / `springBootstrap`, `filePath` absolute, `sensitive: false`. Entry keys are display keys from the registry, with locations from the parsers. Documents with no entries produce no layer.

- [ ] **Step 1: Write the failing tests** in `test/unit/springConfigData.test.ts`. Assert layer labels in order unless stated otherwise:
  - Base order: `src/main/resources/application.yml`, `src/main/resources/config/application.yml`, `application.yml`, `config/application.yml`, `config/a/application.yml`, `config/b/application.yml` (needs `listDirs`).
  - Same folder, `.properties` above `.yml` above `.yaml`.
  - Profiles `dev,local`: classpath base files, then classpath `-dev` then `-local`, then file base, then file `-dev`, `-local`. Bootstrap layers come before all application layers in the same pattern.
  - Gated document: `application.yml` with document 2 `spring.config.activate.on-profile: dev` sits right after document 1 and below `application-dev.yml`. Per the spec's *Planner's calls*, verify this against Spring Boot's `ConfigDataEnvironmentContributors` first, then pin what Spring does and cite it in the test comment. A non-matching gated document gives no layer.
  - Review Focus 3: `application.yml` `spring:\n  datasource.url: a` and `application.properties` `spring.datasource.url=b` produce the same entry key in both layers.
  - Review Focus 4: invalid YAML in `application-dev.yml` → one error diagnostic, and the other layers are present.
  - `spring.profiles.include: common` in the base doc → `active` includes `common`, and `application-common.yml` is loaded. A group in the base doc expands.
  - `spring.profiles.active` inside `application-dev.yml` or a gated document → error diagnostic at its location, ignored.
  - `spring.config.import` present → one info diagnostic saying it is not simulated; the same for `spring.config.location`, `spring.config.additional-location`, `spring.config.name`.
  - `describeConfigData` lists `common`, `default`, `dev`, `local` from file names and on-profile values, and returns `baseActive` from a base `spring.profiles.active`.
  - `watchPaths` includes a missing `src/main/resources/application-dev.properties`.
- [ ] **Step 2: Run** `npx vitest run test/unit/springConfigData.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `loadConfigData`.** Phase 1 reads every non-profile file (bootstrap and application, all locations, all documents). From matching ungated documents it collects `spring.profiles.include`, `spring.profiles.group.*` and `spring.profiles.default`, then calls `resolveProfiles` with `selected`. Phase 2 reads the profile files for `active`. It then orders all documents per the spec's *Precedence model* and registers keys in that order.
- [ ] **Step 4: Run the tests and lint.** Expected: PASS.
- [ ] **Step 5: Commit** (`test:` then `feat: load Spring config data documents in Boot 2.4+ order`).

---

### Task 9: `SpringProvider`

**Files:**
- Create: `src/spring/springProvider.ts`
- Test: `test/unit/springProvider.test.ts`

**Interfaces:**
- Consumes: Tasks 2, 3 (`KeyStyle`), 5, 7, 8; `parseDotenv` (`src/sources/dotenv.ts`) for `envFile`; `mergeLayers` (`src/engine/merge.ts`) for the internal winner pass.
- Produces:
  ```ts
  export interface SpringProviderOptions {
    fs: FileSystem;
    osEnv: Record<string, string>;
    workspaceFolder: string | undefined; // folder whose .vscode/launch.json is read
  }
  export class SpringProvider implements ConfigProvider { constructor(options: SpringProviderOptions) }
  ```
  `describe()`:
  - `profiles` = names of the applicable Java launch configs;
  - `profileEnvironments` from `configProfiles`;
  - `environments` = `describeConfigData().profiles`;
  - `defaultSelection` per the spec's *Default selection* (the first config's profile list when it sets one);
  - `mergeLabel` as in Global Constraints, `envVarSeparator: '_'`, `keyStyle: 'spring'`;
  - `watchGlobs` exactly as in the spec's *Watch targets*.

  `buildLayers()` appends layers in the spec's precedence order 3–6 after `loadConfigData`.

- [ ] **Step 1: Write the failing tests** in `test/unit/springProvider.test.ts`. Use an in-memory project at `/p` with `/w/.vscode/launch.json` and `test/unit/composeProvider.test.ts` as the style reference. Merge the built layers with `mergeLayers(layers, DEFAULT_MASK_PATTERNS)` and assert on the merged entries:
  - `describe()` returns the fields above. A launch config whose `projectName` names another project is not listed.
  - OS env `MY_APP_FOO=env` overrides `my.app.foo: file` (winner from `envOs`, file value overridden). `PATH` is absent. `SPRING_MAIN_BANNER_MODE` is present.
  - Selecting a launch config adds `Environment (launch.json: <name>)`, `System properties (<name>)` and `Command line (<name>)` layers in that order. Its `envFile` layer sits just below its `env`. Its `cwd` moves the `file:./` locations.
  - Placeholder `app.url: http://${server.host:localhost}:${server.port}` with `server.port=9090` resolves on the winning contribution only. The overridden contribution keeps its raw text. The winner's `references` are `['server:port']` (display keys), and the location is unchanged.
  - A placeholder reading an unfiltered OS env var (`${DB_PASSWORD}`) adds `DB_PASSWORD` to the `envOs` layer, and the merged value is masked as sensitive.
  - `${user.home}` unresolved → info diagnostic. `${nope}` → warning at the value's location. A cycle → error diagnostic. No diagnostic text contains a property value.
  - `SPRING_APPLICATION_JSON` in OS env → info diagnostic saying it is not simulated.
  - An info diagnostic `Active profiles: dev, db` is reported.
  - `watchPaths` contain `loadConfigData`'s paths plus `/w/.vscode/launch.json`, the build file, and the selected config's `envFile`.
- [ ] **Step 2: Run** `npx vitest run test/unit/springProvider.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `SpringProvider`.** Placeholders: after building all layers, run `mergeLayers(layers, [])` to find each key's winning layer. Replace that layer's entry with `{ ...entry, value: resolved, references }` and leave the other layers' entries untouched.
- [ ] **Step 4: Run the tests and lint.** Expected: PASS.
- [ ] **Step 5: Commit** (`test:` then `feat: add Spring Boot configuration provider`).

---

### Task 10: Ecosystem wiring, fixture, integration test, docs

**Files:**
- Create: `src/spring/ecosystem.ts`, `test/fixtures/SpringApp/` (Maven fixture), `test/fixtures/SpringApp/EXPECTED.md`, `test/unit/springFixture.test.ts`, `test/integration/springProjects.test.ts`
- Modify: `src/hostEcosystems.ts` (register `SPRING_ECOSYSTEM` before Python), `package.json` (description, keywords `spring`, `spring boot`, `java`; extend both menu `when` regexes with `application.*\.(properties|ya?ml)`, `bootstrap.*\.(properties|ya?ml)`, `pom.xml`, `build.gradle(.kts)?`), `README.md`, `CHANGELOG.md` (Unreleased)
- Check: the existing Node/Compose/Python fixtures still discover the same projects (no `SpringApp` leakage into `test/integration/*` assertions that count projects; update counts only when they enumerate all fixtures).

**Interfaces:**
- Consumes: `SpringProvider` (Task 9) and the discovery exports (Task 6).
- Produces:
  ```ts
  export const SPRING_ECOSYSTEM: Ecosystem; // kind 'spring', tag '[Spring]', discover via findFiles(SPRING_MARKER_GLOB, SPRING_EXCLUDE_GLOB) + findSpringProjects, ownsFileName: ownsSpringFileName
  ```
  `createProvider` uses `nodeFileSystem`, `osEnvironment()`, and the workspace folder containing `project.dir`.

- [ ] **Step 1: Build the fixture** `test/fixtures/SpringApp/`. It has `pom.xml` (artifactId `spring-app`); `src/main/resources/application.yml` (a base document plus a document gated by `on-profile: dev`, `spring.profiles.group.dev: db`, and a placeholder); `application.properties` overriding one YAML key; `application-dev.yml`, `application-db.properties`, `config/application.yml`, `bootstrap.yml`. No `.vscode/launch.json` in the fixture; the fixture test passes `osEnv` in memory.
- [ ] **Step 2: Write `EXPECTED.md`.** For profiles `dev` and OS env `SPRING_APP_GREETING=from-env`, list each asserted key with the value actuator `/env/{key}` would report and the winning property source. Cite the Spring Boot reference section ("Externalized Configuration", "Profiles") for each ordering decision.
- [ ] **Step 3: Write the failing `test/unit/springFixture.test.ts`.** It reads the real fixture through `nodeFileSystem`, runs `SpringProvider`, and asserts every key and value in `EXPECTED.md`. Run it with `npx vitest run test/unit/springFixture.test.ts`. Expected: FAIL until `SPRING_ECOSYSTEM`/wiring compiles, or PASS if Task 9 already covers it. Either way the values must match `EXPECTED.md`.
- [ ] **Step 4: Implement `src/spring/ecosystem.ts`** and register it. Update `package.json`.
- [ ] **Step 5: Write `test/integration/springProjects.test.ts`**, modeled on `test/integration/composeProjects.test.ts`. It opens `SpringApp/src/main/resources/application.yml`, runs the show command, waits for the panel state with the `[Spring]` project, and asserts the default environment, the merge label, one relaxed-bound key's value and its winning layer label. It then posts a selection of `dev` and asserts the profile-specific winner.
- [ ] **Step 6: Run** `npm run lint`, `npm run test:unit` and `npm run test:integration`. Expected: all pass, including the existing .NET, Python, Node and Compose suites.
- [ ] **Step 7: Update README** (supported sources, precedence, relaxed binding, what is not simulated, case-insensitive matching note) **and CHANGELOG** (Unreleased: `Added` Spring Boot support).
- [ ] **Step 8: Commit** in this order: `test: add SpringApp fixture and expected values`, `feat: register the Spring Boot ecosystem`, `test: add Spring integration test`, `docs: document Spring Boot support`.
