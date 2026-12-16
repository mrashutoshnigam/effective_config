# Export and refresh tuning settings design (issue #16)

## Intent

Fit different workflows: fewer keystrokes to export in the format someone always uses, and refresh behavior that suits large or unusual repositories.

## Goals

- `effectiveConfig.export.defaultFormat`: `json` (default), `flat` or `env`. The Export picker lists that format first, so Enter takes it.
- A new **flat JSON** export: one object whose keys are full key paths in the ecosystem's own style, e.g. `{"Logging:LogLevel:Default": "Warning"}`, masked or with every value revealed. Empty sections are skipped, as in `KEY=value`.
- `effectiveConfig.refresh.debounceMs`: integer from 0 to 10000, default `200`, the previously fixed delay.
- `effectiveConfig.watch.extraGlobs`: globs relative to the project folder whose changes also refresh the panel. Default `[]`, `resource` scope.
- An invalid value falls back to the default, with a warning in the panel that names the setting. Invalid globs are dropped one by one. A glob is invalid when it is not a non-empty string, is absolute, contains a backslash, or has a `.` or `..` segment, because VS Code never matches those.

## Non-goals

- Skipping the picker, which would make the other formats unreachable.
- A default that reveals secrets. Reveal-all stays a separate choice with its confirmation.
- Warnings for settings that already exist; they keep their silent fallback.
- Blocking broad globs such as `**/*`. The README says what they cost.

## Approaches considered

1. **What "flat" means.** (a) A new flat JSON format. (b) The existing `KEY=value`, leaving two values for a setting the issue lists three for. The user chose (a).
2. **Where the settings are read.** (a) The shared `readSettings`, which gains a `diagnostics` list. (b) A separate panel settings module, which adds plumbing for three values. The user approved (a).

## Left to the builder

Helper names and exact message wording.
