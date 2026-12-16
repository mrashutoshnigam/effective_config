# Changelog

## 0.5.0

### Added

- .NET host variables: `ASPNETCORE_*` and `DOTNET_*` variables also show without their prefix, in a new lowest layer, as `WebApplication.CreateBuilder` loads them (`ASPNETCORE_URLS` sets `URLS`). Most .NET panels and exports gain keys such as `ENVIRONMENT`; set `effectiveConfig.dotnet.hostEnvVars` to `false` for the previous view.
- .NET user secrets: `UserSecretsId` is also read from the nearest `Directory.Build.props`, with `$(MSBuildProjectName)` expanded. `effectiveConfig.dotnet.userSecrets` turns user secrets off for apps that do not load them.
- .NET switch mappings: `effectiveConfig.dotnet.switchMappings` maps switches such as `-f` in a launch profile's `commandLineArgs` to configuration keys.
- OS environment settings: `effectiveConfig.osEnv.mode` (`filtered` default, `all`, `none`) with `osEnv.include` and `osEnv.exclude` globs control which OS variables the OS layer shows, in every language with such a layer. Defaults keep the current behavior. Environment selection and placeholder resolution still read the full OS environment.
- Discovery controls: `effectiveConfig.discovery.ignoredFolders` (replaces each ecosystem's built-in ignore list when set; empty keeps the defaults), `effectiveConfig.discovery.include` (workspace-relative globs that restrict which projects are listed) and `effectiveConfig.defaultEnvironment` / `effectiveConfig.defaultEnvironmentByProject` (preselected environment, global or per project name, when the project offers it). The default lists are unchanged, but folder names now match case-insensitively and only below the workspace folder.
- Masking controls: `effectiveConfig.unmaskPatterns` (allowlist), `effectiveConfig.maskPatternsByEcosystem` (extra patterns per ecosystem) and `effectiveConfig.maskValueShapes` (opt-in masking of JWTs and high-entropy tokens under any key). An allowlisted key is still masked when it comes from a secret layer or is expanded from a masked key.
- Export and refresh tuning: a flat JSON export keyed by full key path; `effectiveConfig.export.defaultFormat` (`json` default, `flat`, `env`) picks the format offered first; `effectiveConfig.refresh.debounceMs` (default 200) sets the refresh delay; `effectiveConfig.watch.extraGlobs` refreshes the panel when extra files change. Invalid values fall back to the default with a warning in the panel.
- Compare environments: **Compare** in the toolbar lists the keys added, removed or changed between the shown selection and another profile or environment, for every ecosystem, with the source of both values, filters and search. Secrets are compared but stay masked.
- Gap report: **Gaps** in the toolbar lists keys declared in `.env.example` but not set (Python, Node, Laravel, Rails), keys left blank in `appsettings.json`, and keys only one environment sets, each with its source and without values.
- Custom layers: the new `effectiveConfig.layers.custom` setting adds JSON, YAML, dotenv or `.properties` files to any project's merge, with provenance, for sources the extension does not simulate (for example `AddYamlFile("config/local.yaml")` in .NET). Each entry sets a `path` (with `{env}`), an optional `format` (inferred from the file name), `kind`, `sensitive` and `projects` filter, and a `priority`: `highest` (default), `lowest`, `after:<kind>` or `before:<kind>`. Invalid entries are skipped with a warning, and `package.json` declares the setting's schema.
- Laravel support: folders with `artisan` are `[Laravel]` projects. The environment picker simulates the shell's `APP_ENV`: Laravel loads `.env.{APP_ENV}` instead of `.env` when it exists, and OS variables win. A cached configuration (`bootstrap/cache/config.php`) gives a warning.
- Rails support: folders with `config/application.rb` are `[Rails]` projects, in dotenv-rails order (`.env` < `.env.{env}` < `.env.local` < `.env.{env}.local`, `.env.local` skipped in `test`, OS wins), with the environment from `RAILS_ENV` / `RACK_ENV` and a note when the Gemfile lacks dotenv.
- Go support: modules requiring Viper are `[Go]` projects: the config file `ReadInConfig` finds (JSON, TOML, YAML), an optional `{configName}.{env}` overlay, `AutomaticEnv` with prefix and key replacer, and the env and flags of Go launch configurations. New settings `effectiveConfig.go.viper.configName`, `configPaths`, `envPrefix` and `envKeyReplacer`. The `envFile` of a launch configuration is a layer of its own, with links to its lines.
- Rust support: crates depending on `config` are `[Rust]` projects: `config/default`, `config/{run mode}` and `config/local` in TOML, JSON or YAML, then `Environment::with_prefix("APP")` variables. New settings `effectiveConfig.rust.configFiles`, `envPrefix`, `envPrefixSeparator`, `envSeparator` and `environmentVariables`.
- TOML configuration files are read with line provenance (new dependency `smol-toml`). Viper and config-rs merge like Helm: maps merge, lists replace.
- `artisan`, `Gemfile`, `go.mod` and `Cargo.toml` get the Explorer and editor-title triggers.
- Internal: Helm's replace merge moved to `src/sources/structuredValues.ts` (`applyReplaceMerge`); the `helm` key style is now `dotted`.

### Changed

- Faster panels: opening a panel in a large workspace searches once for the project files of all languages (Kubernetes keeps its own search), and large JSON files and merges are read and masked faster.

## 0.4.1

### Fixed

- Secret-named files are masked in every ecosystem. Values from Compose `env_file` and compose files, Spring `application-*` and launch `envFile` files, Kubernetes ConfigMap manifests, and files matched through `{env}` (`.env.secret`, `appsettings.secret.json`) were shown although the README promised that a file named `*secret*` is masked. Folder names inside the project now count everywhere.
- Compose values substituted from a secret-named project env file, and Kubernetes `configMapKeyRef` values from a secret-named manifest, are masked.
- Compose values stay masked when a secret reaches them through another variable of the project env file.

## 0.4.0

### Added

- Helm support: folders with `Chart.yaml` are shown as `[Helm]` projects. The panel shows the values the chart's templates receive: `values.yaml`, the values file picked in the environment dropdown (`-f`), `effectiveConfig.helm.valueFiles` and `effectiveConfig.helm.set` (`--set`), with the winner and override chain of every value. Templates are not rendered.
- Helm merge semantics: maps merge, while lists and other values replace the lower value whole (unlike .NET, which merges arrays by index), and `null` deletes a key; an info marks each replacement and deletion. `--set` supports dotted paths, `{a,b}` lists, `name[n]` indexes and `\.` / `\,` escapes. Keys are shown and copied as `--set` paths.
- New settings `effectiveConfig.helm.valueFiles` and `effectiveConfig.helm.set`. `Chart.yaml` and values files get the Explorer and editor-title triggers.
- Kubernetes support: folders holding a static Deployment, StatefulSet, DaemonSet, ReplicaSet, Job, CronJob or Pod manifest are shown as `[K8s]` projects. The panel shows a container's environment as the kubelet builds it: `envFrom` ConfigMaps and Secrets (with `prefix`) in order, then `env`, with `configMapKeyRef` / `secretKeyRef` resolved from the folder's manifests, `$(VAR)` expansion, base64-decoded and masked Secret values, and errors for missing non-optional references.
- Internal: `parseYamlLayer` reports the kind of every mapping and sequence (`collections`), and a `helm` key style formats `--set` paths.
- Spring Boot support: Maven and Gradle projects with an `application.*` or `bootstrap.*` file are shown as `[Spring]` projects. The panel shows the effective configuration for the chosen active profiles in the Spring Boot 2.4+ default config data order, with the winner and override chain of every property. Covers `.properties` and YAML (multi-document files, `spring.config.activate.on-profile`), profile groups and includes, relaxed binding (`my-app.first-name`, `myApp.firstName` and `MYAPP_FIRSTNAME` are one property), `${placeholder:default}` resolution, OS environment variables, and the `env`, `envFile`, `vmArgs` and `args` of the Java configurations in `.vscode/launch.json`.
- Spring files and build files get the Explorer and editor-title triggers.
- Copy and export use Spring key and environment-variable names (`spring.datasource.url`, `SPRING_DATASOURCE_URL`) for Spring projects.

## 0.3.0

### Added

- Docker Compose provider: folders with `compose.yaml` / `docker-compose.yml` are shown as `[Compose]` projects. The panel shows the environment of the chosen service: `env_file` entries, then `environment` per compose file (base, then override), with the winner and override chain of every variable.
- Compose interpolation (`${VAR:-d}`, `${VAR:?e}`, `${VAR:+r}` and their unset-only forms, nested defaults, `$$`), with the OS over the selected env file. Missing `:?` variables are error diagnostics at their line, quoting the author's message as written so no secret is expanded into it; unset variables are warnings. `env_file` values also see the service's `environment` and earlier `env_file` lines, and a bare `KEY` line takes its value from them, as in compose-go. Relative `env_file` paths in override files resolve from the first compose file's folder.
- The environment picker of a Compose project simulates `--env-file`. `COMPOSE_FILE`, `COMPOSE_PATH_SEPARATOR`, `COMPOSE_PROFILES`, `COMPOSE_ENV_FILES` and the `!reset` / `!override` merge tags are honoured.
- New setting `effectiveConfig.compose.files` lists the compose files to load, like `docker compose -f`. The env file and the env-file dropdown then come from the first listed file's folder.
- Compose files, `COMPOSE_FILE` entries and `env_file` paths outside the workspace are read with an info naming each one; missing `COMPOSE_FILE` entries are watched.
- Compose files get the Explorer and editor-title triggers.
- Internal: `parseYamlLayer` accepts `knownTags` and reports tagged nodes and null scalars.
- Node provider: `package.json` folders with `.env` files are shown as `[Node]` projects, with the `.env` order of the framework found in their dependencies: Vite, Next.js, Create React App, dotenv-flow, or a generic order for unknown frameworks.
- Node mode detection from `MODE` (Vite) and `NODE_ENV`; Next.js, CRA and dotenv-flow skip `.env.local` under `test`; `VITE_`, `NEXT_PUBLIC_` and `REACT_APP_` OS variables are shown even when no file defines them.
- New setting `effectiveConfig.node.framework` forces a framework instead of detecting it.
- Internal: shared `DotenvProviderBase` (env file layers, `{env}` patterns, expansion, OS filtering) now backs the Python provider; behaviour is unchanged.
- Internal: each ecosystem lives in its own folder and is registered with one line in `src/hostEcosystems.ts`.
- "No project" messages no longer name specific languages.
- Internal: `parseYamlLayer` reads YAML layers with line and column provenance (multiple documents, anchors, merge keys). No language uses it yet.

## 0.2.0

- Python provider: merges `.env`, `.env.{env}`, `.env.local` and `.env.{env}.local` with OS variables in python-dotenv order (OS wins by default, `fileOverridesOs` to flip).
- Profiles from `.vscode/launch.json` (`debugpy` / `python`) with `env` and `envFile`, and environment detection from `APP_ENV` / `ENV` / `ENVIRONMENT` / `PYTHON_ENV`.
- `${VAR}` / `${VAR:-default}` expansion with secret propagation: values expanded from secrets stay masked.
- `*TOKEN*` added to the default mask patterns (also affects .NET).
- Mixed workspaces: .NET and Python projects in one project switcher, `.env*` Explorer and editor-title triggers.

## 0.1.0 — initial release

- Merged .NET configuration viewer with tree and flat views, search, and per-value provenance with override chains.
- Simulated default `WebApplication.CreateBuilder` merge order: JSON layers, user secrets, environment variables, command-line args.
- Project, launch profile and environment selection.
- Masking of sensitive values with per-value reveal.
- Copy value, key path or environment variable name; export as JSON or `KEY=value`.
- Auto-refresh on configuration file changes.
