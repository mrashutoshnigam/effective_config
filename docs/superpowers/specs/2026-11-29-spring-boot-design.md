# Java/Spring Boot configuration support — design

Ticket: [#8 E4: Java/Spring Boot configuration support](https://github.com/mrashutoshnigam/effective_config/issues/8). Depends on #4 (dotenv provider base, ecosystem registry) and #5 (YAML parser with provenance), both merged.

## Intent

Show the effective Spring Boot configuration for a chosen set of active profiles and a chosen run configuration. For every property the panel shows the winning value and the override chain, so a developer can see why the application got a value without starting it and querying actuator `/env`.

## Goals

- A new `[Spring]` ecosystem in its own folder (`src/spring/`), registered in `src/hostEcosystems.ts` before Python.
- Reads `application.properties`, `application.yml`, `application.yaml`, their `application-{profile}.*` variants, and `bootstrap.*` / `bootstrap-{profile}.*`.
- A `.properties` parser with line/column provenance, including multi-document files (`#---` and `!---`).
- Active profiles from the selection, `SPRING_PROFILES_ACTIVE`, `spring.profiles.active`, expanded by `spring.profiles.include` and `spring.profiles.group`, with Spring Boot 2.4+ multi-profile precedence.
- Documents gated by `spring.config.activate.on-profile` (YAML `---` documents and properties `#---` documents).
- Relaxed binding: every source's keys (`myApp.firstName`, `my-app.first-name`, `my_app.first_name`, `MYAPP_FIRSTNAME`, `MY_APP_FIRST_NAME`, `a.b[0].c`, `MY_LIST_0_NAME`) merge as one property.
- `${key}` and `${key:default}` placeholders in values are resolved against the merged result, as actuator does.
- Project discovery via `pom.xml`, `build.gradle` and `build.gradle.kts`.
- VS Code `launch.json` Java configurations as launch profiles: `env`, `vmArgs` (`-Dkey=value`) and `args` (`--key=value`).

## Non-goals

- `spring.config.import`, `spring.config.location`, `spring.config.additional-location`, `spring.config.name`, `SPRING_APPLICATION_JSON`, the legacy pre-2.4 `spring.profiles:` document key, Spring Cloud Config Server, `@PropertySource`, `@TestPropertySource`, devtools properties and `RandomValuePropertySource`. When one of these keys (or `SPRING_APPLICATION_JSON` in an env layer) is present, raise one info diagnostic per key saying it is not simulated.
- Running Java, Maven or Gradle, or reading build output (`target/classes`, `build/resources`). Everything is simulated from source files.
- Spring Boot versions before 2.4.

## Anti-goals

- No diagnostic or label quotes a property's value (same convention as `src/sources/yamlLayer.ts`).
- Configuration files and `launch.json` are untrusted input. Placeholder resolution is bounded (nesting depth, total expansions, output length) and detects cycles, so a crafted file cannot hang the extension host. The YAML limits from #5 already bound alias expansion.
- No change to merge, tree or masking behavior for the existing ecosystems. The only host change is one optional, additive field on `ProjectDescription`.

## Decided with the user

- **Launch profile dropdown = `launch.json` Java configurations.** `ProjectDescription.profiles` lists the `type: "java"` configurations in `.vscode/launch.json` of the workspace folder, in source order. A configuration contributes:
  - `env` (object of strings) as an environment layer above the OS environment;
  - `vmArgs` (string or string array): each `-Dkey=value` is a Java system property;
  - `args` (string or string array): each `--key=value` is a command-line property, as Spring's `SimpleCommandLinePropertySource` parses them.

  `profileEnvironments[name]` is the profile list the configuration sets, taken from the highest of `args` `--spring.profiles.active`, `vmArgs` `-Dspring.profiles.active`, `env` `SPRING_PROFILES_ACTIVE`, or `undefined` when it sets none. Selecting a configuration preselects that list, as .NET does with `launchSettings.json`.
- **Environment dropdown = active profiles.** `Selection.environment` is a comma-separated profile list, e.g. `dev,local`; the existing `Custom…` box lets the user type any list. `environments` lists every profile name found in `application-{p}.*` / `bootstrap-{p}.*` file names and in `on-profile` values (single names only; expressions are skipped), sorted, plus `default`. The selection is the authoritative active-profile list: profile keys found in the layers do not change it, except that `spring.profiles.include` and `spring.profiles.group` expand it (below).
- **Default selection.** `SPRING_PROFILES_ACTIVE` from the OS environment, else `spring.profiles.active` from the base `application.*` documents not gated by a profile, else `default`. With a first launch configuration, its profile list (when set) wins, as for .NET.
- **Spring Boot 2.4+ / 3.x semantics only.**
- **Relaxed binding in the provider, plus a display hint (approach 1).** See *Keys*.
- **Placeholders are resolved.** See *Placeholders*.
- **OS environment filter.** Keep only variables whose relaxed-bound key's first segment equals the first segment of a key defined in any file layer, plus every `SPRING_*` variable. This mirrors `filterOsEnv` in `src/sources/envVars.ts`.
- **Discovery.** Every directory containing `pom.xml`, `build.gradle` or `build.gradle.kts` that also has an `application.*` or `bootstrap.*` file in `src/main/resources/`, `src/main/resources/config/`, the directory itself or its `config/` folder is one project. Multi-module builds yield one project per module. Ignored folders: `node_modules`, `target`, `build`, `.gradle`, `bin`, `out`.

## Keys

Engine keys stay `:`-separated and lower-case-compared. The provider maps every source key to a **canonical key** and to a **display key**:

- **Canonical key** (identity, after Spring's `ConfigurationPropertyName` rules): split on `.` and `[n]` (`a.b[0].c` → `a`, `b`, `0`, `c`), bracketed non-numeric map keys (`[a.b]`) become one segment, then each non-indexed segment is lower-cased with `-` and `_` removed. Env var names: split on `_`, lower-case, segments that are all digits become indexes (`MY_LIST_0_NAME` → `my`, `list`, `0`, `name`), as Spring's `SystemEnvironmentPropertyMapper` does.
- **Display key**: the first form seen for a canonical key in layer order (lowest priority first), segments joined with `:`. A key seen only in an env var or `launch.json` env displays as its lower-case segments (`my:app:foo`). Every layer emits the display key, so the engine merges all forms as one key without engine changes.
- **YAML keys containing dots** (`spring.datasource.url: x` at the root) are split like properties keys. Locations come from the YAML parser, so every value still jumps to its line and column.

`ProjectDescription` gains one optional field, `keyStyle?: 'spring'` (exact shape left to the builder, provided it is serializable and optional). When set:

- copy key path and the panel's key display joins segments with `.` and writes numeric segments as `[n]` (`spring.datasource.url`, `my.list[0].name`);
- env var name and env export produce Spring's env form: upper-case, segments joined by `_`, dashes removed (`SPRING_DATASOURCE_URL`, `MY_LIST_0_NAME`);
- JSON export is unchanged.

All other ecosystems leave it unset and behave exactly as today; existing tests must pass unchanged.

## Precedence model

Lowest priority first, one engine layer per source document:

1. **Bootstrap** — `bootstrap.*` then `bootstrap-{profile}.*`, using the same location and profile ordering as `application`. (Spring Cloud loads them in a parent context that `application` overrides.)
2. **Config data** — `application` files, following Spring Boot's default `spring.config.location` (`optional:classpath:/;optional:classpath:/config/` then `optional:file:./;optional:file:./config/;optional:file:./config/*/`):
   1. `src/main/resources/application.*`, then `src/main/resources/config/application.*`;
   2. the same two locations' `application-{profile}.*` files, for each active profile in order (last profile wins);
   3. `<project>/application.*`, `<project>/config/application.*`, `<project>/config/*/application.*` (subdirectories in sorted order);
   4. the same three locations' profile-specific files, for each active profile in order.

   Within one location, `.properties` beats `.yml` beats `.yaml` (the `.properties` layer is placed above). Within one file, later documents beat earlier ones. A document with `spring.config.activate.on-profile` is included only when its profile expression matches the active profiles (`!`, `&`, `|` and parentheses supported, as `Profiles.of`), and a profile-gated document ranks with the profile-specific files of its location. Label: the file's path relative to the project, plus `(document N)` for multi-document files.
3. **OS environment** — filtered as above, relaxed-bound. Kind `envOs`.
4. **Launch configuration `env`** — the selected configuration's `env`. Kind `envProfile`, label `Environment (launch.json: <name>)`.
5. **System properties** — the selected configuration's `vmArgs` `-D` entries. Label `System properties (<name>)`.
6. **Command line** — the selected configuration's `args` `--key=value` entries. Kind `commandLine`, label `Command line (<name>)`.

`mergeLabel`: `Simulated — Spring Boot 2.4+ default config data order`.

## Profiles

The active list starts as the selection (split on `,`, trimmed, empties dropped). Then, as Spring Boot does:

- `spring.profiles.include` values from loaded documents are added after the profile that loaded them;
- each profile named in `spring.profiles.group.<name>` expands to its group members, inserted right after it;
- with an empty list, `default` (or `spring.profiles.default`) is the active profile.

Expansion is bounded and cycle-safe. `spring.profiles.active` and `spring.profiles.include` inside a profile-specific document are invalid in Spring Boot 2.4+; report an error diagnostic at their location and ignore them. The final active list is reported as an info diagnostic, e.g. `Active profiles: dev, local, db`.

## Placeholders

After merging, every winning value is scanned for `${name}` and `${name:default}` (nested placeholders allowed, `\${` escapes not interpreted, as Spring's `PropertyPlaceholderHelper`). `name` is looked up by canonical key in the merged result. A resolved value records the keys it read in `LayerEntry.references`, so the existing masking marks it sensitive when it was built from a sensitive key. An unresolvable placeholder without a default leaves the text as written and adds a warning diagnostic at the value's location. Depth, expansion count and output length are bounded; a cycle is an error diagnostic.

How resolution is done inside the layer model is left to the builder (resolving per contribution against the merged lookup, or adding a synthetic top layer), provided overridden contributions still show their raw text and the winner shows the resolved value with its original location.

## Settings

No new settings. Masking uses `effectiveConfig.maskPatterns` as today (the defaults already catch `spring.datasource.password`).

## Ecosystem wiring

Kind `spring`, tag `[Spring]`, `projectFile` = the build file (`pom.xml` preferred over `build.gradle.kts` over `build.gradle`), `ownsFileName` claims `application*.properties|yml|yaml`, `bootstrap*.*`, `pom.xml` and `build.gradle*`. The explorer and editor-title menus in `package.json` also match those names. A Spring project's directory never also yields a Python fallback project.

## Watch targets

Every candidate file in every location (existing or not, for the selected profiles), `.vscode/launch.json`, and the build file. `watchGlobs`: `src/main/resources/**/application*.{properties,yml,yaml}`, `src/main/resources/**/bootstrap*.{properties,yml,yaml}`, `application*.{properties,yml,yaml}`, `bootstrap*.{properties,yml,yaml}`, `config/**/application*.{properties,yml,yaml}`, `config/**/bootstrap*.{properties,yml,yaml}`.

## Acceptance

- A fixture project `test/fixtures/SpringApp/` (Maven) with base, profile-specific, multi-document and `config/` files, a group, an include, a placeholder, a relaxed-bound env var and a `launch.json`. A `EXPECTED.md` next to it documents, for that input, the value actuator `/env` would report for each asserted key, with the Spring Boot reference documentation section that justifies it. Unit tests assert those values.
- Dedicated unit tests for multi-profile ordering and for relaxed binding.
- An `@vscode/test-electron` integration test opens the fixture and asserts the panel state.
- Per the ticket's delivery rules: TDD, Vitest unit tests for every parser and provider path including errors, README and CHANGELOG, doc comments on every new type and function, no regression in other ecosystems.

## Planner's calls (from the builder check)

- **Env var to key matching.** The `_` split alone cannot tell `my.app` from `my-app` from `myApp`, so env vars are matched against known keys the way Spring's `SystemEnvironmentPropertyMapper` maps a property name to env names. For each canonical key from the file layers, build its dashed form (camelCase becomes kebab-case, `_` becomes `-`, as `DataObjectPropertyName.toDashedForm`), then its env forms: upper-case, `.` to `_`, `-` removed, `[n]` to `_n` (`MYAPP_FIRSTNAME`), plus the legacy form with `-` to `_` (`MY_APP_FIRST_NAME`). Spring's own mapper builds the modern form from `Form.UNIFORM` (dashes dropped), so `MY_APP_FIRSTNAME` is not a form of `my-app.first-name`; it falls back to `my:app:firstname`. (Corrected during implementation of #26.) An env var whose name equals one of those forms (case-insensitive) takes that key. An env var matching none falls back to the `_` split (lower-case segments, all-digit segments as indexes). The OS-env filter keeps variables that matched a file key, variables whose first `_` segment equals the first segment of a file key's env form, every `SPRING_*` variable, and variables read by placeholders (below).
- **Profile-gated documents keep their file position.** A document gated by `spring.config.activate.on-profile` stays at its place inside its file. It ranks above the earlier documents of that file, below the next file in the location order, and so below every `application-{p}.*` file. Several gated documents of different profiles are ordered by document position, not by active-profile order. Verify this against Spring Boot's `ConfigDataEnvironmentContributors` before writing `EXPECTED.md`, and cite the source there. If the source disagrees, follow Spring and record the correction in the plan.
- **Placeholder lookup scope.** A placeholder is looked up in the merged result first. On a miss it is looked up in the full, unfiltered environment: OS env, then launch `env` and `envFile`, then system properties and command line. When it is found there, the variable is added to its env layer as a normal entry, so the masking patterns apply to it. Names of well-known JVM properties (`user.*`, `java.*`, `os.*`, `file.*`, `line.separator`) that are not set get an info diagnostic ("not simulated") instead of a warning.
- **Launch configurations per project.**
  - A configuration is listed for a project when its `projectName` equals the project's name, or its `cwd` resolves to the project directory.
  - The project's name is the Maven `artifactId`, else the directory name.
  - A configuration with neither field is listed for every project.
  - When the selected configuration sets `cwd`, that directory replaces the project directory for the `file:./` locations.
  - `${workspaceFolder}`, `${workspaceFolderBasename}` and `${env:NAME}` are expanded in `cwd`, `env`, `vmArgs` and `args`.
  - `envFile` is supported. It is parsed with the existing dotenv parser and becomes a layer just below the configuration's `env`.
- **`keyStyle` plumbing.** Additive changes are allowed in `src/panel/messages.ts` (`ViewState`), `src/panel/session.ts`, `src/panel/actions.ts`, `src/engine/export.ts` and the webview render code, to carry the style to copy, export and key display. Existing test files must pass unchanged.
- **References are display keys.** `LayerEntry.references` holds display keys, because the engine's sensitivity propagation looks keys up by lower-cased display key.
- **Profile keys are invalid in every profile-specific document.** `spring.profiles.active`, `spring.profiles.include` and `spring.profiles.default` are invalid in `application-{p}.*` files and in documents gated by `on-profile`, as in Spring's `InvalidConfigDataPropertyException`. Each one found is an error diagnostic and is ignored.

## Left to the builder

- Module split inside `src/spring/` and the exact `keyStyle` shape.
- Encoding of `.properties` files: follow what Spring Boot's `OriginTrackedPropertiesLoader` does and record the source in a code comment.
- Exact `.properties` syntax corner cases (continuation lines, `\uXXXX`, separators `=` / `:` / whitespace, `!` and `#` comments) per `java.util.Properties` and Spring's loader.
- YAML lists in Spring: `a: [x, y]` binds as `a[0]`, `a[1]`; the existing YAML flattening already produces numeric segments.
- Fixture layout beyond the items listed under *Acceptance*.

## Approaches considered

1. **Provider maps keys to canonical form, plus an optional `keyStyle` display hint (picked).** All relaxed-binding logic stays in `src/spring/`; the engine is untouched; the only shared change is one optional field used by copy and export. Trade-off: a key known only from an env var shows in lower-case dotted form, as Spring's own `/env` does.
2. **Pluggable key comparison in the engine.** Cleaner in principle, but touches merge, tree and masking for every ecosystem to serve one; regression risk. Rejected.
3. **No host change.** Keys would copy as `spring:datasource:url`, which no Spring user can paste. Rejected.
