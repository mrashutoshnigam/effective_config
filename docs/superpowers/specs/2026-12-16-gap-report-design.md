# Gap report design (issue #18)

## Intent

Catch configuration that someone forgot: a key the project documents but the environment does not set, or a key that only one environment knows.

## Goals

- A **Gaps** button in the toolbar opens a list of key names and sources, never values. Every entry opens the file at the line. Search works on key paths.
- **Missing:** a key declared in `.env.example` that the shown selection does not have. Python, Node, Laravel and Rails. A variable set in the OS counts as present, because the panel hides OS variables no file defines. `KEY` without `=` declares a key too, and an empty value in the environment counts as set.
- **Still blank:** a key whose value is blank in the base .NET JSON file (`appsettings.json`, or the first configured layer without `{env}`) and still blank in the shown selection.
- **Only in one environment:** the merged result is built for every listed environment with the shown profile. A key that exactly one of them has is listed with that environment. Empty sections do not count.
- The report names what it checked, so "no gaps" cannot be mistaken for "nothing was checked".
- An environment that cannot be read is reported and left out. Compare and Gaps are never open together. Nothing is computed while Gaps is off.

## Non-goals

- Reporting every `appsettings.json` key that `appsettings.{Env}.json` does not repeat.
- Other template names (`.env.sample`, `.env.template`), keys missing from some but not all environments (Compare shows those), and custom environment names.
- Editing, exporting the report, or Problems-panel entries.

## Approaches considered

1. **What "missing from the environment" means for `appsettings.json`.** (a) Keys that are still blank. (b) Every key the environment file does not repeat. The file is always merged, so its keys are never absent, and (b) lists nearly every default. The user chose (a).
2. **Who knows the template.** (a) An optional `ConfigProvider.readTemplate`, next to the rest of a language's file rules. (b) The session looks for known file names, which puts language rules in shared code. (a) is the builder's call.

## Left to the builder

Names, styling and message wording.
