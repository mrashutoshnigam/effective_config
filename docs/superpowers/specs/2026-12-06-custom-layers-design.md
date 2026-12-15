# Custom layers setting design (issue #11)

## Intent

Let users add a configuration file the extension does not know about to any project's merge, without a new provider. The example to support: a .NET app calling `builder.Configuration.AddYamlFile("config/local.yaml")` should show `config/local.yaml` in the panel with the winner, the override chain and click-through provenance of each value.

## Goals

- One setting, `effectiveConfig.layers.custom`, that works for every ecosystem with no provider changes.
- Formats: `json`, `yaml`, `dotenv`, `properties`.
- Users control where a custom layer sits in the merge order.
- Can be scoped to some projects, through folder settings (multi-root) and a `projects` filter (one folder holding several projects).
- Invalid entries never break the panel: each one gives a diagnostic and is skipped.
- `package.json` declares a JSON schema so the settings editor flags bad entries while typing.

## Non-goals

- Reproducing each ecosystem's own merge rules for custom layers. A custom layer merges key by key, as the engine merges every layer. In Helm, Viper and config-rs projects, a list in a custom YAML file therefore merges item by item instead of replacing the whole list. This is documented.
- Variable expansion in custom dotenv files: values are taken as written.
- Re-running a provider's own logic over custom keys. For example, the .NET provider only shows OS variables whose top-level key appears in a JSON layer, and keys found only in a custom layer do not widen that filter. This is documented.

## Approaches considered for `priority`

1. **Anchor (chosen).** `"highest"` (the default), `"lowest"`, `"after:<kind>"` or `"before:<kind>"`, where `<kind>` is a layer kind (`json`, `userSecrets`, `envOs`, `envProfile`, `commandLine`, `dotenv`, ...). Layer counts change with the environment, profile and which files exist, so an anchor names a stable point in the order. `"highest"` matches the common case of `AddYamlFile` called after `CreateBuilder`.
2. **Numeric slots.** Give provider layers fixed numbers per ecosystem (files 100, secrets 200, env 300) and slot custom layers between them. This needs a table per ecosystem, which is more to maintain and harder to explain. Rejected.

The user chose the anchor meaning.

## Design

### Setting

`effectiveConfig.layers.custom`: an array, `resource` scope, default `[]`. Each item:

| Field | Required | Meaning |
|---|---|---|
| `path` | yes | File path relative to the project folder (or absolute). `{env}` is replaced by the selected environment. |
| `format` | no | `json`, `yaml`, `dotenv` or `properties`. When omitted it is inferred from the extension (`.json`; `.yaml`/`.yml`; `.properties`; `.env` or a name starting with `.env`). An entry whose format cannot be inferred is invalid. |
| `kind` | no | Layer kind, default `custom`. Other custom entries can anchor on it. |
| `sensitive` | no | Masks the whole layer. Default: true when the path names `secret` (the rule other file layers use), else false. |
| `priority` | no | `highest` (default), `lowest`, `after:<kind>`, `before:<kind>`. |
| `projects` | no | Globs (`*` = any characters, case-insensitive) matched against the project folder relative to its workspace folder, using `/`. `.` is the workspace folder itself. When omitted, the entry applies to every project. |

The setting is read with the project's folder as scope, so a folder's `.vscode/settings.json` in a multi-root workspace applies to its projects only.

### Placement

The provider's layers are the base list. Each valid custom entry resolves to a slot in that list:

- `lowest` gives slot 0, `highest` gives the slot after the last layer.
- `after:k` gives the slot after the last layer of kind `k`; `before:k` gives the slot of the first layer of kind `k`. Kinds compare case-insensitively.
- When no base layer has kind `k`, the entry goes to `highest` with an info diagnostic.

Custom layers sharing a slot keep the order of the setting, so a later entry has higher priority. Anchors match provider layers only, not other custom layers.

### Reading

- `json`: `parseJsonLayer`. `yaml`: `parseYamlLayer` (all documents). `properties`: the Spring `parseProperties` (all documents), with names split on `.` and `[n]` becoming `:n`. `dotenv`: `parseDotenv`, with names split on the project's `envVarSeparator` (`__` for .NET).
- Layer id `custom:<n>` (index in the setting), label = the path relative to the project folder (using `/`), `filePath` set, so values click through.
- Parse diagnostics pass through. A missing file gives an info and its path is watched. A file outside the workspace is read, with an info naming it, as Compose does for outside files.

### Diagnostics for invalid entries

Each message starts with `effectiveConfig.layers.custom[i]`, never quotes a file value, and the entry is skipped:

- not an object, or `path` missing or empty;
- `format` not one of the four, or not inferable;
- `priority` not one of the accepted forms;
- `kind` or `sensitive` or `projects` with the wrong type.

A non-array setting value gives one warning and is ignored.

### Where it plugs in

A provider decorator, `withCustomLayers(provider, deps)`, wraps every provider built by the panel. It calls the inner `describe` and `buildLayers`, then reads and places the custom layers, adds their diagnostics and watch paths. Code lives in `src/customLayers/`. The panel already re-renders when any `effectiveConfig` setting changes.

## Left to the builder

File names inside `src/customLayers/`, exact diagnostic wording, and the fixture layout.
