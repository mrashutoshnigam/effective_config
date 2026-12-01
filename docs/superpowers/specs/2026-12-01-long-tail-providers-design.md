# Long-tail providers: Laravel, Rails, Go (Viper), Rust (config-rs) — design

Ticket: [#10 E6: Long-tail providers](https://github.com/mrashutoshnigam/effective_config/issues/10). Depends on #4 and #5 (merged) and reuses the structured-values merge from #9 (PR #39), so this branch stacks on `feat/helm-kubernetes-support`.

## Intent

Cover four more ecosystems with thin providers: each reuses the shared dotenv base or the structured-values merge, adds only its framework's file order and env-variable mapping, and ships with a fixture and tests.

## Decided with the user

- **One PR for all four languages.** Each language lives in its own folder and its own commits, so it can still be reviewed or reverted on its own.
- **TOML through `smol-toml`** (BSD-3-Clause, no dependencies, TOML 1.0). It returns plain values, so a small line scanner locates keys for provenance.

## Shared groundwork (refactor)

- Move Helm's replace merge (`applyHelmMerge`, `ValuesSource`, `yamlValuesSource`) from `src/helm/values.ts` to `src/sources/structuredValues.ts` as `applyReplaceMerge`, with two options: the tool name used in the replace note, and whether `null` deletes (Helm only). Helm keeps identical behaviour and messages.
- Add `jsonValuesSource` (reusing `parseJsonLayer` for located entries plus the parsed shape) and `tomlValuesSource` (`smol-toml` values, located by a line scan of `[table]`, `[[array]]` and `key =` lines; inline values locate at their key).
- Rename key style `helm` to `dotted` (`a.b[0]`, `\.` escapes); Helm, Viper and config-rs use it.

## Laravel (`src/laravel/`, tag `[Laravel]`)

- **Discovery:** a folder holding `artisan`.
- **Files:** exactly one file, as `LoadEnvironmentVariables::checkForSpecificEnvironmentFile` does: `.env.{APP_ENV}` when the shell's `APP_ENV` is set and that file exists, else `.env`.
- **Dropdown:** the shell's `APP_ENV`: `(unset)` first, then each `X` of `.env.X` (not `example`). Default: the OS `APP_ENV`, else `(unset)`.
- **Order:** the file, then OS variables; OS wins (phpdotenv's immutable repository). Expansion via the shared dotenv rules.
- **Config cache:** `bootstrap/cache/config.php` present gives a warning that Laravel ignores `.env` until `php artisan config:clear`.

## Rails (`src/rails/`, tag `[Rails]`)

- **Discovery:** a folder holding `config/application.rb`.
- **Files (dotenv-rails):** lowest first `.env`, `.env.{env}`, `.env.local` (skipped when the environment is `test`), `.env.{env}.local`, then OS variables, which win.
- **Environment:** `RAILS_ENV`, then `RACK_ENV`, from the OS only (Rails reads it before dotenv loads), else `development`.
- **Gem check:** when the `Gemfile` names neither `dotenv` nor `dotenv-rails`, an info says Rails does not load `.env` files without it.

## Go with Viper (`src/go/`, tag `[Go]`)

- **Discovery:** a folder whose `go.mod` requires `github.com/spf13/viper`.
- **Config file:** `ReadInConfig`'s search: for each path in `effectiveConfig.go.viper.configPaths` (default `[".", "config"]`), the first `{configName}.{json,toml,yaml,yml}` (Viper's extension order), `configName` from `effectiveConfig.go.viper.configName` (default `config`). Other Viper formats found are noted as not read.
- **Environment overlay:** the dropdown lists `{configName}.{env}.{ext}` files next to the config file (the common `MergeInConfig` pattern); the default `(none)` loads no overlay. Maps merge, lists replace, as in Viper's `mergeMaps`.
- **Env (AutomaticEnv):** for each key of the merged config, the variable `PREFIX_` + upper-cased key with `.` replaced by `effectiveConfig.go.viper.envKeyReplacer` (default `_`). Prefix from `effectiveConfig.go.viper.envPrefix` (default empty: no prefix). Only keys present in the config are matched, as `AllSettings` does.
- **Profiles:** Go configurations of `.vscode/launch.json`: `env` and `envFile` add process variables; `args` `--key=value` / `-key value` become a flags layer (BindPFlags uses the flag name as the key).
- **Order, lowest first:** config file, overlay, env, flags.

## Rust with config-rs (`src/rust/`, tag `[Rust]`)

- **Discovery:** a folder whose `Cargo.toml` has a `config` dependency.
- **Files:** `effectiveConfig.rust.configFiles`, default `["config/default", "config/{env}", "config/local"]` (the config-rs hierarchical example). A name without extension resolves like `File::with_name`: `.toml`, `.json`, `.yaml`, `.yml`; more than one match is a warning. Missing files are infos.
- **Environment:** dropdown lists names from `config/*` other than `default` and `local`; default from the OS `RUN_MODE` or `APP_ENV` (`effectiveConfig.rust.environmentVariables`), else `development`.
- **Env (`Environment::with_prefix`):** every OS variable starting with `effectiveConfig.rust.envPrefix` (default `APP`) and the prefix separator (`effectiveConfig.rust.envPrefixSeparator`, default: the separator when set, else `_`); the rest lower-cased and split on `effectiveConfig.rust.envSeparator` (default `__`).
- **Order:** files in order, maps merged and lists replaced as config-rs's path `set` does, then env.

## Non-goals

- Laravel `config/*.php` defaults and `env()` fallbacks, Rails credentials and `config/*.yml`, Viper defaults/`Set`/remote providers/HCL/INI/properties, config-rs sources built in code, `try_parsing` and list separators, Ruby dotenv's `$VAR` without braces and `$(command)`.

## Anti-goals

- No value in a diagnostic. Config files are untrusted: YAML keeps its limits; JSON and TOML files over 1 MiB are refused with an error.
- Host and engine unchanged apart from the shared-module refactor; Node and Python behaviour unchanged.

## Approaches considered

1. **Thin providers on the shared base and the structured merge (picked).** Laravel and Rails are dotenv presets; Viper and config-rs share one structured merge with Helm.
2. **One generic "configurable files + env prefix" provider driven only by settings.** Less code, but no framework defaults, so nothing works out of the box.
3. **Run the apps (`php artisan config:show`, a Go/Rust probe binary).** Exact, but executes untrusted workspace code. Rejected.
