# Effective Config Viewer

[![Release (bump, tag & publish)](https://github.com/mrashutoshnigam/effective_config/actions/workflows/release.yml/badge.svg)](https://github.com/mrashutoshnigam/effective_config/actions/workflows/release.yml)
[![Publish to VS Code Marketplace](https://github.com/mrashutoshnigam/effective_config/actions/workflows/publish.yml/badge.svg)](https://github.com/mrashutoshnigam/effective_config/actions/workflows/publish.yml)

**See the exact configuration your .NET, Python, Node or Spring app, Docker Compose service, Helm chart, Kubernetes container, Laravel, Rails, Go (Viper) or Rust (config-rs) app will load — every value, and where it came from.**

Config is spread across layers: `appsettings.json`, environment overrides, user secrets, `.env` files, OS variables, launch profiles. Effective Config Viewer merges them the way your framework does and shows you the final result in one panel — with the winning source of every value and the chain of what it overrode.

Nothing is built or run. The merge is reproduced in the extension, so you see the result without starting your app.

*Tree view — merged configuration with the winning source for every value:*

![Tree view — merged configuration with per-value source](media/screenshot.png)

*Flat view — every key as `Section:Key`, searchable:*

![Flat view — every key as Section:Key](media/screenshot-flat.png)

## Features

- **Merged view, one panel.** The final config for a chosen environment, as a tree or a flat `Section:Key = value` list. Search by key or value.
- **Provenance for every value.** See which layer won and the full override chain. Click a source to jump to the exact line that set it.
- **.NET, Python, Node, Docker Compose, Spring Boot, Helm and Kubernetes, side by side.** .NET projects (`.csproj` + `appsettings.json`), Python projects (`.env` + a project marker), Node projects (`package.json` + `.env`), Compose projects (`compose.yaml` or `docker-compose.yml`), Spring projects (`pom.xml` or `build.gradle` + `application.*`), Helm charts (`Chart.yaml`), folders of static Kubernetes manifests, Laravel (`artisan`), Rails (`config/application.rb`), Go modules using Viper and Rust crates using config-rs share one switcher, tagged `[.NET]` / `[Python]` / `[Node]` / `[Compose]` / `[Spring]` / `[Helm]` / `[K8s]` / `[Laravel]` / `[Rails]` / `[Go]` / `[Rust]`.
- **Faithful merge order.** .NET: the default `WebApplication.CreateBuilder` order (host variables → JSON layers → user secrets → env vars → command-line args). Python: python-dotenv order, OS-wins by default, flip with one setting. Node: the order of the framework found in `package.json` (Vite, Next.js, Create React App, dotenv-flow). Compose: `env_file` → `environment`, base file → override file, with Compose interpolation. Spring Boot: the 2.4+ config data order, then OS environment and the launch configuration. Helm: `values.yaml` → `-f` files → `--set`, with Helm's list-replace rule. Kubernetes: `envFrom` → `env`, as the kubelet builds a container's environment. Laravel: `.env` or `.env.{APP_ENV}` instead. Rails: the dotenv-rails order. Viper: config file → overlay → env → flags. config-rs: config files → `APP__` variables.
- **Launch profiles.** Reads `launchSettings.json` (.NET) and `.vscode/launch.json` (Python and Java); the profile preselects the environment.
- **Secrets stay hidden.** Values from secret layers or matching a mask pattern are masked and never sent to the webview until you reveal them one at a time. Values expanded from a secret stay masked too.
- **Copy & export.** Copy a value, key path, or env-var name. Export the merged result as nested JSON, flat JSON keyed by full path (`{"Logging:LogLevel:Default": "Warning"}`) or `KEY=value`.
- **Compare environments.** See what is added, removed or changed between two environments or profiles, with the source of both values. See [Compare two environments](#compare-two-environments).
- **Find gaps.** List keys an environment probably lacks: declared in `.env.example` but not set, left blank in `appsettings.json`, or set in one environment only. See [Find configuration gaps](#find-configuration-gaps).
- **Auto-refresh.** The panel updates when any source file changes, keeping your expanded and revealed state.

## Open the panel

- Command Palette → **Effective Config: Show Merged Configuration**
- Right-click an `appsettings*.json`, `.csproj`, `.env`, `.env.*` or compose file (`compose.yaml`, `docker-compose.yml`, their `.yml`/`.yaml` variants and override files) in the Explorer
- Right-click an `application*.properties|yml|yaml`, `bootstrap*` file, `pom.xml` or `build.gradle(.kts)` for a Spring project
- Right-click a Helm `Chart.yaml`, `values.yaml` or `values-*.yaml` file, or an `artisan`, `Gemfile`, `go.mod` or `Cargo.toml` file
- The editor-title button while an `appsettings*.json`, `.env*`, compose, Spring or Helm values file is open

Pick the project, launch profile and environment at the top of the panel. For a Compose project, the profile picker chooses the service and the environment picker chooses the env file. For a Spring project, the profile picker chooses a Java launch configuration and the environment picker chooses the active profiles (comma-separated). For a Helm chart, the environment picker chooses the values file passed as `-f`. For a Kubernetes folder, the profile picker chooses the container.

## Compare two environments

**Compare** in the toolbar lists the keys that differ between the shown selection (left) and another one (right). Pick the other launch profile and environment in the second bar; for a Compose project that is the service and the env file, for a Kubernetes folder the container.

- **Added** keys exist only on the right, **removed** ones only on the left, and **changed** ones have another value. Each button hides or shows its kind; equal keys are only counted.
- Click a source to open the line that sets the value. Search matches key paths and visible values.
- Secrets stay masked on both sides, even when you revealed them in the normal view. A masked row tells you that the secret differs.
- Copy and export keep working on the shown selection, not on the differences.

## Find configuration gaps

**Gaps** in the toolbar lists keys that the shown environment probably lacks. The list holds key names and sources, never values. Click a source to open the line.

- **Missing** (Python, Node, Laravel, Rails): declared in `.env.example` but not set in the shown environment. A variable set in the OS counts as set, and so does an empty value.
- **Still blank** (.NET): blank in `appsettings.json`, such as `"ApiKey": ""`, and not filled by any other source.
- **Only in one environment** (every ecosystem): set in exactly one of the listed environments, with the shown launch profile.

While the list is open, every refresh reads all listed environments. An environment that cannot be read is reported and left out.

## How the merge works

### .NET (lowest priority first)
1. Host variables *(`ASPNETCORE_*`, then `DOTNET_*`, without the prefix)*
2. `appsettings.json`
3. `appsettings.{Env}.json`
4. `appsettings.secrets.json` *(when present)*
5. User Secrets *(Development only, via `UserSecretsId`)*
6. Environment variables *(OS, filtered, then the launch profile's)*
7. Command-line args *(profile `commandLineArgs`)*

- **Host variables:** `ASPNETCORE_URLS` sets `URLS` below `appsettings.json`, and still shows under its full name with the other environment variables. Values come from the OS variables shown and the launch profile. Turn this layer off with `effectiveConfig.dotnet.hostEnvVars`.
- **`UserSecretsId`** is read from the `.csproj`, else from the nearest `Directory.Build.props` in the project folder or above it, which may be outside the workspace. `$(MSBuildProjectName)` is expanded; an id using any other property gives an info. Turn user secrets off with `effectiveConfig.dotnet.userSecrets`.
- **Switch mappings:** list the ones your app passes to `AddCommandLine(args, switchMappings)` in `effectiveConfig.dotnet.switchMappings`, e.g. `{"-f": "Feature:Enabled"}`. `-f 1`, `-f=1`, `--feat 1` and `/feat=1` are mapped, ignoring case.

### Python (lowest priority first; OS wins by default)
1. `.env`
2. `.env.{env}`
3. `.env.local`
4. `.env.{env}.local`
5. OS environment variables *(filtered)*
6. Launch profile `envFile`, then `env`

Set `effectiveConfig.python.fileOverridesOs` to move the files above OS variables (python-dotenv `override=True`). `.env` parsing follows python-dotenv rules, including `${VAR}` / `${VAR:-default}` expansion.

### Node (lowest priority first; OS variables always win)
The framework is detected from the `package.json` dependencies (first match: `next`, `react-scripts`, `vite`, `dotenv-flow`) or forced with `effectiveConfig.node.framework`.

| Framework | Files | Mode from | `.env.local` under `test` | OS variables shown even when no file defines them |
| --- | --- | --- | --- | --- |
| Vite | `.env`, `.env.local`, `.env.{mode}`, `.env.{mode}.local` | `MODE`, then `NODE_ENV` | loaded | `VITE_*` |
| Next.js | `.env`, `.env.{mode}`, `.env.local`, `.env.{mode}.local` | `NODE_ENV` (`development`, `production`, `test`) | skipped | `NEXT_PUBLIC_*` |
| Create React App | same as Next.js | `NODE_ENV` (`development`, `production`, `test`) | skipped | `REACT_APP_*` |
| dotenv-flow | same as Vite | `NODE_ENV` | skipped | none |
| Generic (no known framework) | same as Next.js | `NODE_ENV` | loaded | none |

The mode is read from the OS, then `.env`; `development` when neither names one. Keys stay flat (no `__` nesting).

### Docker Compose (lowest priority first)
The panel shows the environment the selected service's container would receive, without running Docker.

1. Each `env_file` of the service, in order. The string, list and `{ path, required }` forms are read. Relative paths in every compose file, override files included, are relative to the first loaded compose file's folder, as Compose evaluates paths relative to the base file. Lists from override files are appended to the base file's list.
2. The service's `environment` in each compose file, base file first, then the override file. Map and list (`NAME=value`) forms are read. An override that sets one variable keeps the base file's others, and shows the base value in the override chain.

Values are interpolated the way Compose does it. The OS environment wins over the selected env file, and an env file line may use the OS or its own earlier lines. An `env_file` value looks a variable up in the OS and the selected env file, then in the service's `environment`, then in the service's earlier `env_file` lines. A bare `KEY` line in an `env_file` takes the value from the OS or the selected env file, then from the service's `environment`, and is left out when neither sets it.

- **Interpolation forms:** `$VAR`, `${VAR}`, `${VAR:-default}`, `${VAR-default}`, `${VAR:?error}`, `${VAR?error}`, `${VAR:+replacement}`, `${VAR+replacement}`, nested expressions in defaults, and `$$` for a literal `$`. Values in `env_file` files are interpolated too, except single-quoted ones.
- **Missing values:** an unset variable without a default becomes an empty string, with a warning. A missing `:?` / `?` variable anywhere in a loaded compose file is an error diagnostic at its line, even in another service. It shows the author's message as written, without interpolating it so a secret cannot leak into it, and the key stays visible with an empty value.
- **Value-less variables:** `FOO:` and `- FOO` take the value from the OS or the env file. When neither sets it, the variable is left out and an info says so. If that happens in an override file, the variable is removed from the container even when a lower `environment` or an `env_file` sets it, because `environment` wins over `env_file` even when undefined.
- **Merge tags:** `!reset` and `!override` on a service's `environment` or `env_file` drop what lower files set. `FOO: !reset null` removes one variable.
- **Env file dropdown:** simulates `docker compose --env-file`. It lists `.env`, then the other `.env.*` and `*.env` files in the project folder, or in the folder of the first `effectiveConfig.compose.files` entry when that is set. `COMPOSE_FILE` does not move it, as Compose reads the env file before applying `COMPOSE_FILE`. `.env` is preselected, unless `COMPOSE_ENV_FILES` in the OS names another listed file first (as a name, a relative or an absolute path; case is ignored on Windows).
- **Compose files:** `effectiveConfig.compose.files` when set (like `-f`), else `COMPOSE_FILE` from the OS or the env file (split on `COMPOSE_PATH_SEPARATOR`; `;` on Windows, `:` elsewhere), else the first of `compose.yaml`, `compose.yml`, `docker-compose.yaml`, `docker-compose.yml` with its override file (`compose.override.*` or `docker-compose.override.*`).
- **Files outside the workspace:** compose files, `COMPOSE_FILE` entries and `env_file` paths outside every workspace folder are still read, as Compose reads them, with an info naming each one.
- **Profiles:** a service gated by `profiles` stays in the picker. When none of its profiles is in `COMPOSE_PROFILES`, an info names the profiles it needs.

Variable names are matched case-insensitively, as for Python and Node, so `PATH` and `Path` merge as one key.

### Spring Boot (lowest priority first)
The panel shows what the Spring `Environment` reports for the selected active profiles (the values actuator `/env` would show), under the label "Simulated — Spring Boot 2.4+ default config data order". Spring property names are matched case-insensitively as well.

1. `bootstrap.*` files (the Spring Cloud bootstrap context is the parent).
2. `application.*` files, location group by location group: first the classpath group (`src/main/resources/`, then `src/main/resources/config/`), then the file group (project folder, `config/`, `config/*/`). The file group beats the classpath group. Inside a group every `application-{profile}.*` file beats all base files, and `.properties` beats `.yml` / `.yaml` of the same name. A document gated by `spring.config.activate.on-profile` keeps its position inside its file, so it beats the earlier documents of that file but loses to every later file of the group, including all profile files.
3. OS environment variables.
4. The selected Java launch configuration: `envFile`, `env`, `vmArgs` (`-Dkey=value`) and `args` (`--key=value`).

- **Profiles:** active profiles come from the environment picker. Its default is the first launch configuration's `spring.profiles.active` (from `env`, `vmArgs` or `args`), else `SPRING_PROFILES_ACTIVE`, else `spring.profiles.active` in the base files, else `default`. `spring.profiles.include` profiles (from the command line, system properties, launch `env`, `envFile`, OS environment and the files, added together, highest priority source first) come before the selected ones, and `spring.profiles.group.*` members follow their group. Duplicates and empty names are dropped.
- **Relaxed binding:** `my-app.first-name`, `my-app.firstName` and `my_app.first_name` are one property, written in YAML or `.properties` alike, and `spring:\n  datasource.url` equals `spring.datasource.url`. OS variables match as Spring maps them: upper-case, `.` to `_`, dashes dropped (`my-app.first-name` is `MYAPP_FIRSTNAME`), `[0]` to `_0`.
- **Placeholders:** `${name}` and `${name:default}` resolve against the merged result, then the OS and launch variables. Cycles and runaway expansion end with a diagnostic, and an unresolved placeholder stays as written with a warning. Copy and export use Spring names (`spring.datasource.url`, `SPRING_DATASOURCE_URL`).
- **Not simulated:** `spring.config.import`, `spring.config.location`, `spring.config.additional-location` and `spring.config.name` and the pre-2.4 `spring.profiles` document key (one info per key, whether set in a file, the environment, `vmArgs` or `args`), `SPRING_APPLICATION_JSON`, JVM system properties that are not set in the launch configuration, `@PropertySource`, `@ConfigurationProperties` defaults and values computed in code, and Spring Cloud Config servers.

### Helm (lowest priority first)
The panel shows the values a chart's templates receive from `helm install`, under the label "Simulated — helm install". Templates are not rendered.

1. The chart's `values.yaml`.
2. The values file picked in the environment dropdown, like `-f`. It lists `values.yaml` (chart defaults only), then every `values-*.yaml` and `values.*.yaml` (`.yml` too) in the chart folder.
3. Each file in `effectiveConfig.helm.valueFiles`, in order, like more `-f` flags. A listed file that does not exist is an error, as Helm fails.
4. `effectiveConfig.helm.set`, like `--set`, in order.

- **Lists replace, maps merge.** Helm merges two values only when both are maps. A list, a scalar, or a map over a non-map replaces the lower value whole. This differs from .NET, where arrays merge by index: an override with one toleration leaves one toleration, not the override's item plus the chart's second item. The replaced values are not in the override chain; an info at the replacing key names the files it replaced.
- **`null` deletes.** `key: null` in any layer above `values.yaml` (or `--set key=null`) removes the key and everything below it, with an info. A `null` in `values.yaml` itself stays as an empty value.
- **`--set` syntax:** `a.b=v`, comma-separated pairs, `{x,y}` lists, `name[0]` indexes, `\.` for a dot inside a key and `\,` for a comma in a value. All entries are parsed into one map, as Helm does, so `list[0]=x` in one entry and `list[1]=y` in another build one list, which still replaces the chart's list. A malformed entry is skipped with an error that names its position but not its text.
- **Keys** are shown and copied as `--set` paths (`image.tag`, `tolerations[0].key`, `podAnnotations.prometheus\.io/scrape`). Values files named for secrets (`values-secrets.yaml`) are masked as a whole. Helm keys are case-sensitive, but the panel merges keys case-insensitively, like every other ecosystem, so `image` and `Image` show as one key.

### Kubernetes (lowest priority first)
The panel shows the environment the kubelet gives one container of a static workload manifest (Deployment, StatefulSet, DaemonSet, ReplicaSet, Job, CronJob or Pod). A folder is a `[K8s]` project when one of its YAML files holds such a workload. Pick the container in the profile picker (`Deployment/web › app`; init containers as `› init:name`; ` (namespace)` when the workload names one).

1. Each `envFrom` source, in order (`envFrom ConfigMap/name`, `envFrom Secret/name`, with its `prefix`). A later source wins for a repeated key.
2. The container's `env`, in order. `env` wins over `envFrom`, and a later item over an earlier one with the same name.

- **References** (`envFrom`, `configMapKeyRef`, `secretKeyRef`) resolve against the ConfigMaps and Secrets in the YAML files of the same folder, in the workload's namespace (`default` when unset). A missing object or key is an error, because the pod would not start, unless it is `optional: true`, which is an info.
- **Secrets:** `data` is base64-decoded, and `stringData` wins over `data`. Secret values, and `env` values built from them, are masked.
- **`$(VAR)`** in an `env` value expands to a variable defined before it, from `envFrom` or an earlier `env` item. An unknown reference stays as written, and `$$` is a literal `$`, as in the kubelet.
- **`fieldRef` and `resourceFieldRef`** values are only known in the cluster; they show as `<fieldRef: metadata.name>`.
- **Case:** the container gets `Foo` and `FOO` as two variables, but the panel merges keys case-insensitively, like every other ecosystem, and shows them as one. A warning names such variables.

### Laravel (one env file; OS variables win)
A folder holding `artisan` is a `[Laravel]` project. The environment picker is the shell's `APP_ENV`.

1. Exactly one file: `.env.{APP_ENV}` when the shell sets `APP_ENV` and that file exists, else `.env`. This is Laravel's `checkForSpecificEnvironmentFile` rule: the specific file is loaded instead of `.env`, not on top of it. `(unset)` simulates a shell without `APP_ENV`.
2. OS variables, which win (phpdotenv's immutable repository). The simulated shell `APP_ENV` shows as its own layer.

`${VAR}` references expand as for Python. When `bootstrap/cache/config.php` exists, a warning says Laravel ignores `.env` until `php artisan config:clear`.

### Rails (dotenv-rails, lowest priority first; OS variables win)
A folder holding `config/application.rb` is a `[Rails]` project.

1. `.env`, `.env.{env}`, `.env.local` (skipped in `test`), `.env.{env}.local`. dotenv never overrides, so the most specific file wins.
2. OS variables, which win.

The environment comes from `RAILS_ENV`, then `RACK_ENV`, in the OS only (Rails reads it before dotenv loads), else `development`. When the `Gemfile` names neither `dotenv` nor `dotenv-rails` (or there is no `Gemfile`), Rails loads no `.env` file: the files are left out, only OS variables are shown (by default those the files name), and an info says so.

### Go with Viper (lowest priority first)
A folder whose `go.mod` requires `github.com/spf13/viper` is a `[Go]` project. The profile picker lists the Go configurations of `.vscode/launch.json`; the environment picker chooses an overlay file.

1. The config file `ReadInConfig` finds: for each folder in `effectiveConfig.go.viper.configPaths`, the first `{configName}.json`, `.toml`, `.yaml` or `.yml`. When Viper would read another format first (`.hcl`, `.ini`, `.properties` and others), an info says it is not read here.
2. The overlay `{configName}.{env}.{json,toml,yaml,yml}` next to it, merged as `MergeInConfig` does: maps merge, lists replace. `(none)` merges no overlay.
3. `AutomaticEnv`: for every key of the config, the variable `PREFIX_` + the upper-cased key with `.` replaced by `effectiveConfig.go.viper.envKeyReplacer` (`SERVER_PORT` for `server.port`). OS variables first, then the profile's `envFile` and `env`. Empty values are skipped, as `AllowEmptyEnv` is off by default.
4. The profile's `args` as flags (`--name=value`, `-name=value`, `--name value`, bare `--name` = `true`; a negative number such as `--timeout -1` is the value), keyed by flag name as `BindPFlags` does.

Keys are shown as dotted paths (`server.port`). A config file whose path names `secret` is masked as a whole. Defaults and `Set` calls in code, remote providers and flags bound under other names are not seen.

### Rust with config-rs (lowest priority first)
A folder whose `Cargo.toml` depends on `config` is a `[Rust]` project. The environment picker is the run mode substituted for `{env}`.

1. Each file of `effectiveConfig.rust.configFiles` (default `config/default`, `config/{env}`, `config/local`, as in config-rs's hierarchical example). A name without extension matches `.toml`, `.json`, `.yaml` or `.yml` like `File::with_name`; when several exist, a warning names them. Missing files are skipped with an info. A file whose path names `secret` is masked as a whole. Tables merge and other values replace, as config-rs's path `set` does.
2. `Environment::with_prefix`: every OS variable starting with `effectiveConfig.rust.envPrefix` and the prefix separator (matched case-insensitively), the rest lower-cased and split on `effectiveConfig.rust.envSeparator` (`APP__DATABASE__URL` sets `database.url`).

The run mode comes from `RUN_MODE`, then `APP_ENV` (`effectiveConfig.rust.environmentVariables`), else `development`. TOML values keep their meaning (`1_000` shows as `1000`, dates in ISO form), and each value opens at its line.
### Custom layers (any project)
`effectiveConfig.layers.custom` adds files the extension does not read by itself, such as a YAML file a .NET app adds with `AddYamlFile`:

```jsonc
"effectiveConfig.layers.custom": [
  { "path": "config/local.yaml" },
  { "path": "config/shared.{env}.json", "priority": "after:json", "projects": ["src/*"] }
]
```

- **`path`** is relative to the project folder, or absolute. `{env}` is the selected environment. A missing file is watched and an info says it was not found. A file outside the workspace folder is read, and an info names it.
- **`format`** is `json`, `yaml`, `dotenv` or `properties`. When omitted, it comes from the file name (`.json`, `.yaml`/`.yml`, `.properties`, `.env` or `.env.*`). Dotenv names split into keys on the project's separator (`__` for .NET), without variable expansion. Properties names split on `.`, with `[n]` as an index.
- **`priority`** places the layer: `highest` (default, above the command line), `lowest`, `after:<kind>` (after the last built-in layer of that kind) or `before:<kind>` (before the first). Kinds include `json`, `userSecrets`, `envHost`, `envOs`, `envProfile`, `commandLine` and `dotenv`. When no built-in layer has the kind, the layer goes on top with an info. Custom layers at the same place keep the setting's order, the later one higher.
- **`sensitive`** masks the whole layer. When omitted, a path containing `secret` masks it, as for other file layers; `false` shows it.
- **`projects`** limits the entry to project folders matching these globs, relative to the workspace folder (`.` is the folder itself). Folder settings in a multi-root workspace apply to that folder's projects only.
- **`kind`** is recorded on the layer, `custom` by default.

A custom layer merges key by key, like every other layer, so in Helm, Viper and config-rs projects its lists merge item by item instead of replacing the whole list. An invalid entry is skipped with a warning naming its index.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `effectiveConfig.compose.files` | `[]` | Compose files to load, lowest first, like `docker compose -f`, relative to the project folder. A listed file that does not exist is an error. Empty uses `COMPOSE_FILE` or the default compose file and its override. Can be set per folder. |
| `effectiveConfig.dotnet.hostEnvVars` | `true` | Also show `ASPNETCORE_*` and `DOTNET_*` variables without their prefix, in the lowest layer, as the .NET host loads them. Can be set per folder. |
| `effectiveConfig.dotnet.jsonLayers` | `["appsettings.json", "appsettings.{env}.json", "appsettings.secrets.json"]` | JSON layers, lowest first. `{env}` = selected environment. A file whose path contains `secret` is masked as a whole. |
| `effectiveConfig.dotnet.switchMappings` | `{}` | Configuration key by command-line switch, as passed to `AddCommandLine(args, switchMappings)`. An invalid entry is skipped with a warning. Can be set per folder. |
| `effectiveConfig.dotnet.userSecrets` | `true` | Load user secrets in Development. Turn off for apps that do not load them. Can be set per folder. |
| `effectiveConfig.go.viper.configName` | `"config"` | Viper config file name without extension, as `viper.SetConfigName`. Can be set per folder. |
| `effectiveConfig.go.viper.configPaths` | `[".", "config"]` | Folders searched for the Viper config file, in order, relative to the `go.mod` folder. Can be set per folder. |
| `effectiveConfig.go.viper.envKeyReplacer` | `"_"` | Text replacing `.` in variable names, as `viper.SetEnvKeyReplacer`; empty for none. Can be set per folder. |
| `effectiveConfig.go.viper.envPrefix` | `""` | Viper variable prefix, as `viper.SetEnvPrefix`; empty for none. Can be set per folder. |
| `effectiveConfig.helm.set` | `[]` | Helm `--set` values applied last, in order, e.g. `image.tag=v2,replicaCount=3`. Can be set per folder. |
| `effectiveConfig.helm.valueFiles` | `[]` | Helm values files applied after the dropdown's file, lowest first, like `helm install -f`, relative to the chart folder. Can be set per folder. |
| `effectiveConfig.layers.custom` | `[]` | Extra files merged into a project: `path`, optional `format`, `kind`, `sensitive`, `priority` and `projects`. See [Custom layers](#custom-layers-any-project). Can be set per folder. |
| `effectiveConfig.maskPatterns` | `["*Password*", "*Secret*", "*Key*", "*TOKEN*", "ConnectionStrings:*"]` | Case-insensitive globs of keys whose values are masked by default. |
| `effectiveConfig.maskPatternsByEcosystem` | `{}` | Extra mask globs per ecosystem, added to `maskPatterns`, e.g. `{"python": ["*DSN*"]}`. Names are case-sensitive. Ecosystems: `dotnet`, `python`, `node`, `spring`, `compose`, `helm`, `kubernetes`, `laravel`, `rails`, `go`, `rust`. |
| `effectiveConfig.maskValueShapes` | `[]` | Mask a value by its shape under any key, also when the token is inside a longer value (e.g. `Bearer ${TOKEN}`): `jwt`, `highEntropy` (20+ base64/hex characters with a digit and high entropy; a heuristic that can misjudge, for example GUIDs and long paths). |
| `effectiveConfig.unmaskPatterns` | `[]` | Case-insensitive globs of keys that `maskPatterns`, `maskPatternsByEcosystem` and `maskValueShapes` never mask. See [Masking precedence](#masking-precedence). |
| `effectiveConfig.discovery.ignoredFolders` | `[]` | Folder names skipped, at any depth, when looking for projects. Empty keeps each ecosystem's own list (`node_modules`, plus `.git` except for .NET, Node and Spring Boot, `vendor` for Go, Laravel and Rails, `target` for Rust, `bin`/`obj` for .NET, virtual-env folders for Python, build output for Spring Boot). A non-empty list replaces those lists for every ecosystem, so list everything you want skipped. Names match case-insensitively. |
| `effectiveConfig.discovery.include` | `[]` | Only list projects whose workspace-relative folder matches one of these case-insensitive globs (`*` matches any characters, including `/`; `.` is the workspace root), e.g. `["services/*"]`. A glob naming a folder also covers the projects below it. Empty lists every project. Kubernetes discovery reads at most 2000 YAML files before this filter applies, so skip folders full of YAML with `discovery.ignoredFolders`. |
| `effectiveConfig.defaultEnvironment` | `""` | Environment preselected for every project that offers it, in any case, e.g. `Production`. Empty keeps each ecosystem's own default; a project without that environment keeps its own default too. |
| `effectiveConfig.defaultEnvironmentByProject` | `{}` | Preselected environment per project name, e.g. `{"my-api": "Staging"}`. Beats `defaultEnvironment` for every project with that name. |
| `effectiveConfig.node.framework` | `"auto"` | Node framework whose `.env` order is simulated: `auto` (detect from `package.json`), `vite`, `next`, `cra`, `dotenv-flow` or `generic`. |
| `effectiveConfig.osEnv.mode` | `"filtered"` | Which OS variables the OS layer shows: `filtered` (each language's own relevance rules, plus `osEnv.include`), `all`, or `none`. The OS environment still selects the environment and resolves placeholders in every mode. `all` can show secrets whose names no mask pattern matches (for example `DATABASE_URL`): add them to `maskPatterns` or `osEnv.exclude`. Without an OS layer, a custom layer placed `before:envOs` or `after:envOs` goes highest. |
| `effectiveConfig.osEnv.include` | `[]` | Case-insensitive globs of variable names to show in `filtered` mode even when the language finds them irrelevant. |
| `effectiveConfig.osEnv.exclude` | `[]` | Case-insensitive globs of variable names never shown, in any mode other than `none`; wins over `osEnv.include`. |
| `effectiveConfig.python.envFiles` | `[".env", ".env.{env}", ".env.local", ".env.{env}.local"]` | Python env files, lowest first. A file whose path contains `secret` is masked as a whole. |
| `effectiveConfig.python.fileOverridesOs` | `false` | When true, env files override OS variables. |
| `effectiveConfig.python.envPrefixes` | `[]` | OS variables with these prefixes are shown even when no file defines them. |
| `effectiveConfig.python.nestedDelimiter` | `"__"` | Splits keys into the tree; empty string for flat keys. |
| `effectiveConfig.python.environmentVariables` | `["APP_ENV", "ENV", "ENVIRONMENT", "PYTHON_ENV"]` | Variables, in order, that name the active environment. |
| `effectiveConfig.rust.configFiles` | `["config/default", "config/{env}", "config/local"]` | config-rs file sources, lowest first, relative to the `Cargo.toml` folder; `{env}` = run mode. Can be set per folder. |
| `effectiveConfig.rust.envPrefix` | `"APP"` | Prefix of the config-rs `Environment` source; empty reads no variables. Can be set per folder. |
| `effectiveConfig.rust.envPrefixSeparator` | `""` | Text between prefix and key; empty uses the separator when set, else `_`. Can be set per folder. |
| `effectiveConfig.rust.envSeparator` | `"__"` | Text splitting variable names into nested keys; empty keeps keys flat. Can be set per folder. |
| `effectiveConfig.rust.environmentVariables` | `["RUN_MODE", "APP_ENV"]` | Variables, in order, that name the run mode. Can be set per folder. |
| `effectiveConfig.export.defaultFormat` | `"json"` | Format the Export picker offers first, so Enter picks it: `json` (nested), `flat` (one JSON object keyed by full path) or `env` (`KEY=value`). Secrets stay masked unless you choose a "reveal all" entry. |
| `effectiveConfig.refresh.debounceMs` | `200` | Milliseconds to wait after the last change of a watched file before the panel refreshes, from 0 to 10000. |
| `effectiveConfig.watch.extraGlobs` | `[]` | Extra files whose changes refresh the panel, as globs relative to the project folder with `/` separators, e.g. `["config/**/*.ini"]`. They are watched, not read. Keep them narrow: `**/*` refreshes on every build output, and constant writes keep postponing the refresh. Can be set per folder. |

An invalid `export`, `refresh` or `watch` value falls back to its default, and the panel shows a warning naming the setting.

### OS environment filtering

`filtered` keeps what each language already shows: .NET variables whose first key segment is a known top-level key (plus `ASPNETCORE_*` and `DOTNET_*`), Python, Node, Laravel and Rails variables matching a key from a file or a prefix, and Spring variables of known keys or starting `SPRING_`. `all` shows every variable. Go (Viper) and Rust (config-rs) read a variable only through the name a key or prefix implies, so for them `all` and `include` add nothing; `none` and `exclude` still hide variables. Docker Compose, Helm and Kubernetes have no OS layer and ignore these settings.

### Masking precedence

A value is masked when its layer is sensitive (User Secrets, a Kubernetes `Secret`, a secret-named file, a custom layer with `sensitive: true`), or it was taken from a secret-named file into another one (Compose substitution, Kubernetes `configMapKeyRef`), or its key matches `maskPatterns` or the ecosystem's `maskPatternsByEcosystem`, or its value matches an enabled `maskValueShapes` shape, or it was expanded from a masked key. `unmaskPatterns` removes the pattern and value-shape reasons for the keys it matches, and nothing else: a secret layer stays masked, and a value expanded from a masked key stays masked unless that key is allowlisted too. Copy and export follow the same rules; a masked value reaches neither the webview nor a copy until revealed.

A file is secret-named, in every ecosystem, when its path relative to the project contains `secret` in any case: `.env.secret`, `application-secrets.yml`, `secrets/app.env`. Folders above the project do not count. Everything in such a file is masked, harmless values too; to show one, reveal it. Only a custom layer can opt out, with `sensitive: false`.

Key globs use `:` between segments in every ecosystem, also where the panel shows dots: `spring:datasource:*`, not `spring.datasource.*`.

## Known limitations

**.NET:** custom providers, Azure Key Vault / App Configuration, `Program.cs` reordering and legacy `SQLCONNSTR_` prefixes are not reflected. A `UserSecretsId` set under an MSBuild `Condition`, through an explicit `<Import>` or in `Directory.Build.targets` is not evaluated. Arguments written `/key=value` or `key=value` are reported as unsupported.

**Python:** `.flaskenv`, Django settings modules, `os.environ` reads in code, conda `environment.yml`, direnv, Poetry/pipenv auto-loading and pydantic `secrets_dir` are not reflected. Some rare quote escapes are not decoded.

**Node:** `envDir` / `envPrefix` in `vite.config`, `--mode` flags in npm scripts, `env` in `next.config`, env files outside the package folder (monorepos) and `process.env` assignments in code are not reflected. Expansion follows the python-dotenv rules for every preset: `$VAR` without braces stays literal, and dotenv-flow values are expanded although dotenv-flow itself does not expand them.

**Docker Compose:** `extends`, top-level `include` (an info says so), Dockerfile `ENV`, `docker compose run -e`, `secrets` / `configs`, `-p` and `env_file` `format: raw` are not simulated. Only the first file in `COMPOSE_ENV_FILES` is used, and env files resolve from the project folder rather than the working directory. `!reset` and `!override` on other fields are accepted and ignored.

**Helm:** templates are not rendered, so only values are shown. `values.schema.json`, subchart and `global` values, `--set-string`, `--set-file`, `--set-json`, `--set-literal` and `--reuse-values` are not simulated. `--set` values stay text (Helm types `true` or `3`), except `null`.

**Custom layers:** a built-in provider does not look at custom keys. For example, .NET shows an OS variable only when a JSON layer has its top-level key, so a variable overriding a key that only a custom layer has is not shown. Custom lists merge by index in every ecosystem.

**Kubernetes:** only static manifests are read; files holding template syntax (`{{`) are skipped with an info. Kustomize overlays and patches, objects in other folders, `List` objects, service-link variables, the image's own `ENV` and anything the cluster injects are not reflected. Discovery reads at most 2000 YAML files of up to 1 MiB each.

**Laravel:** `config/*.php` defaults and `env()` fallbacks, `php artisan --env`, and Laravel's own `.env` encryption are not reflected.

**Rails:** credentials, `config/*.yml`, and Ruby dotenv's `$VAR` without braces and `$(command)` substitution are not reflected; `${VAR}` expands.

**Go (Viper):** defaults, `Set`, remote key/value stores, `BindEnv` with other names, and `.hcl`, `.ini`, `.properties`, `.env` config formats are not reflected. Flag types are not known, so `-name value` is read as a value even for a boolean flag.

**Rust (config-rs):** sources built differently in code, `try_parsing`, `list_separator` and `.ini`, `.ron`, `.json5` files are not reflected.

## Architecture

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) has diagrams of the overall flow and of how .NET, Python, Node, Docker Compose, Helm, Kubernetes, Laravel, Rails, Viper and config-rs files are processed.

Styled HTML versions are listed below. The links open them through [htmlpreview.github.io](https://htmlpreview.github.io/), a third-party service.

| Scope | Data flow | Precedence |
| --- | --- | --- |
| Overall | [Architecture](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/architecture.html) | |
| .NET | [Data flow](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/config-flow/dotnet.html) | [Precedence](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/config-layers/dotnet.html) |
| Python | [Data flow](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/config-flow/python.html) | [Precedence](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/config-layers/python.html) |
| Node | [Data flow](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/config-flow/node.html) | [Precedence](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/config-layers/node.html) |
| Docker Compose | [Data flow](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/config-flow/compose.html) | [Precedence](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/config-layers/compose.html) |

## Adding a language provider

1. Create a folder `src/<language>/` with a `ConfigProvider`. For dotenv-style languages, extend `DotenvProviderBase` (`src/sources/dotenvProviderBase.ts`) and implement `describe`; it provides environment detection, and `src/sources/dotenvEnvironments.ts` lists environments and watch globs. Override `readProcessEnvironment` if something other than the OS sets process variables.
2. Export an `Ecosystem` from that folder (`src/<language>/ecosystem.ts`): its kind, picker tag, marker files, discovery and provider factory. One search finds the marker files of all languages; `discover` receives every match, so it must pick its own files by name and check its ignored folders.
3. Add it to `ECOSYSTEMS` in `src/hostEcosystems.ts`, before Python: Python's fallback project gives way to projects the earlier ecosystems found.

Everything else stays in the folder: layers may use their own `kind`, and settings are read with `settingsSource()` from `src/hostServices.ts`. Shared modules such as `src/sources/` and `src/hostServices.ts` may gain backward-compatible, language-neutral options when a language needs them; existing callers must keep working unchanged. The one exception is the VS Code manifest: new settings and Explorer or editor-title triggers for other file names must be declared in `package.json`.

## License

MIT
