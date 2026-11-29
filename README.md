# Effective Config Viewer

[![Release (bump, tag & publish)](https://github.com/mrashutoshnigam/effective_config/actions/workflows/release.yml/badge.svg)](https://github.com/mrashutoshnigam/effective_config/actions/workflows/release.yml)
[![Publish to VS Code Marketplace](https://github.com/mrashutoshnigam/effective_config/actions/workflows/publish.yml/badge.svg)](https://github.com/mrashutoshnigam/effective_config/actions/workflows/publish.yml)

**See the exact configuration your .NET, Python or Node app, or Docker Compose service, will load — every value, and where it came from.**

Config is spread across layers: `appsettings.json`, environment overrides, user secrets, `.env` files, OS variables, launch profiles. Effective Config Viewer merges them the way your framework does and shows you the final result in one panel — with the winning source of every value and the chain of what it overrode.

Nothing is built or run. The merge is reproduced in the extension, so you see the result without starting your app.

*Tree view — merged configuration with the winning source for every value:*

![Tree view — merged configuration with per-value source](media/screenshot.png)

*Flat view — every key as `Section:Key`, searchable:*

![Flat view — every key as Section:Key](media/screenshot-flat.png)

## Features

- **Merged view, one panel.** The final config for a chosen environment, as a tree or a flat `Section:Key = value` list. Search by key or value.
- **Provenance for every value.** See which layer won and the full override chain. Click a source to jump to the exact line that set it.
- **.NET, Python, Node, Docker Compose and Spring Boot, side by side.** .NET projects (`.csproj` + `appsettings.json`), Python projects (`.env` + a project marker), Node projects (`package.json` + `.env`), Compose projects (`compose.yaml` or `docker-compose.yml`) and Spring projects (`pom.xml` or `build.gradle` + `application.*`) share one switcher, tagged `[.NET]` / `[Python]` / `[Node]` / `[Compose]` / `[Spring]`.
- **Faithful merge order.** .NET: the default `WebApplication.CreateBuilder` order (JSON layers → user secrets → env vars → command-line args). Python: python-dotenv order, OS-wins by default, flip with one setting. Node: the order of the framework found in `package.json` (Vite, Next.js, Create React App, dotenv-flow). Compose: `env_file` → `environment`, base file → override file, with Compose interpolation. Spring Boot: the 2.4+ config data order, then OS environment and the launch configuration.
- **Launch profiles.** Reads `launchSettings.json` (.NET) and `.vscode/launch.json` (Python and Java); the profile preselects the environment.
- **Secrets stay hidden.** Values from secret layers or matching a mask pattern are masked and never sent to the webview until you reveal them one at a time. Values expanded from a secret stay masked too.
- **Copy & export.** Copy a value, key path, or env-var name. Export the merged result as nested JSON or flat `KEY=value`.
- **Auto-refresh.** The panel updates when any source file changes, keeping your expanded and revealed state.

## Open the panel

- Command Palette → **Effective Config: Show Merged Configuration**
- Right-click an `appsettings*.json`, `.csproj`, `.env`, `.env.*` or compose file (`compose.yaml`, `docker-compose.yml`, their `.yml`/`.yaml` variants and override files) in the Explorer
- Right-click an `application*.properties|yml|yaml`, `bootstrap*` file, `pom.xml` or `build.gradle(.kts)` for a Spring project
- The editor-title button while an `appsettings*.json`, `.env*`, compose or Spring config file is open

Pick the project, launch profile and environment at the top of the panel. For a Compose project, the profile picker chooses the service and the environment picker chooses the env file. For a Spring project, the profile picker chooses a Java launch configuration and the environment picker chooses the active profiles (comma-separated).

## How the merge works

### .NET (lowest priority first)
1. `appsettings.json`
2. `appsettings.{Env}.json`
3. `appsettings.secrets.json` *(when present)*
4. User Secrets *(Development only, via `UserSecretsId`)*
5. Environment variables *(OS, filtered, then the launch profile's)*
6. Command-line args *(profile `commandLineArgs`)*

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

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `effectiveConfig.compose.files` | `[]` | Compose files to load, lowest first, like `docker compose -f`, relative to the project folder. A listed file that does not exist is an error. Empty uses `COMPOSE_FILE` or the default compose file and its override. Can be set per folder. |
| `effectiveConfig.dotnet.jsonLayers` | `["appsettings.json", "appsettings.{env}.json", "appsettings.secrets.json"]` | JSON layers, lowest first. `{env}` = selected environment. A pattern containing `secret` is treated as sensitive. |
| `effectiveConfig.maskPatterns` | `["*Password*", "*Secret*", "*Key*", "*TOKEN*", "ConnectionStrings:*"]` | Case-insensitive globs of keys whose values are masked by default. |
| `effectiveConfig.node.framework` | `"auto"` | Node framework whose `.env` order is simulated: `auto` (detect from `package.json`), `vite`, `next`, `cra`, `dotenv-flow` or `generic`. |
| `effectiveConfig.python.envFiles` | `[".env", ".env.{env}", ".env.local", ".env.{env}.local"]` | Python env files, lowest first. A pattern containing `secret` is treated as sensitive. |
| `effectiveConfig.python.fileOverridesOs` | `false` | When true, env files override OS variables. |
| `effectiveConfig.python.envPrefixes` | `[]` | OS variables with these prefixes are shown even when no file defines them. |
| `effectiveConfig.python.nestedDelimiter` | `"__"` | Splits keys into the tree; empty string for flat keys. |
| `effectiveConfig.python.environmentVariables` | `["APP_ENV", "ENV", "ENVIRONMENT", "PYTHON_ENV"]` | Variables, in order, that name the active environment. |

## Known limitations

**.NET:** custom providers, Azure Key Vault / App Configuration, `Program.cs` reordering, `Directory.Build.props` `UserSecretsId`, legacy `SQLCONNSTR_` prefixes and switch mappings are not reflected.

**Python:** `.flaskenv`, Django settings modules, `os.environ` reads in code, conda `environment.yml`, direnv, Poetry/pipenv auto-loading and pydantic `secrets_dir` are not reflected. Some rare quote escapes are not decoded.

**Node:** `envDir` / `envPrefix` in `vite.config`, `--mode` flags in npm scripts, `env` in `next.config`, env files outside the package folder (monorepos) and `process.env` assignments in code are not reflected. Expansion follows the python-dotenv rules for every preset: `$VAR` without braces stays literal, and dotenv-flow values are expanded although dotenv-flow itself does not expand them.

**Docker Compose:** `extends`, top-level `include` (an info says so), Dockerfile `ENV`, `docker compose run -e`, `secrets` / `configs`, `-p` and `env_file` `format: raw` are not simulated. Only the first file in `COMPOSE_ENV_FILES` is used, and env files resolve from the project folder rather than the working directory. `!reset` and `!override` on other fields are accepted and ignored.

## Architecture

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) has diagrams of the overall flow and of how .NET, Python, Node and Docker Compose files are processed.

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
2. Export an `Ecosystem` from that folder (`src/<language>/ecosystem.ts`): its kind, picker tag, discovery and provider factory.
3. Add it to `ECOSYSTEMS` in `src/hostEcosystems.ts`, before Python: Python's fallback project gives way to projects the earlier ecosystems found.

Everything else stays in the folder: layers may use their own `kind`, and settings are read with `settingsSource()` from `src/hostServices.ts`. Shared modules such as `src/sources/` and `src/hostServices.ts` may gain backward-compatible, language-neutral options when a language needs them; existing callers must keep working unchanged. The one exception is the VS Code manifest: new settings and Explorer or editor-title triggers for other file names must be declared in `package.json`.

## License

MIT
