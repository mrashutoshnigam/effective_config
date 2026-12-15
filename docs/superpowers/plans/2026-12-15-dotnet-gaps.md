# .NET Gaps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the four .NET gaps of issue #15.

**Architecture:** `DotnetProvider` gains three optional options, read per folder by a new `src/dotnet/settings.ts`. Id lookup lives in `src/dotnet/userSecrets.ts`, switch mapping in `src/sources/commandLine.ts`, prefix stripping in `src/sources/envVars.ts`.

**Tech Stack:** TypeScript, Vitest, `@vscode/test-electron`.

**Spec:** `docs/superpowers/specs/2026-12-15-dotnet-gaps-design.md`

## Global Constraints

- Doc comments on every new type, function and test.
- Diagnostics never contain an argument value or a configuration value.
- Every new setting is declared in `package.json` with `resource` scope, a description and the default the code uses.
- Tests first; commits use `feat:`, `test:`, `docs:`.

## Review Focus

- A commented-out `<UserSecretsId>` must not count (Task 1).
- An unreadable folder above the project must not break the panel (Task 1).
- A mapped switch without a value must warn by name, not by value (Task 2).
- The same host key from both prefixes: `DOTNET_` wins (Task 3).
- A host variable holding a password must stay masked after the prefix is removed (Task 3).

### Task 1: UserSecretsId from Directory.Build.props

**Files:** Modify `src/dotnet/userSecrets.ts`, `src/dotnet/dotnetProvider.ts`. Test `test/unit/userSecrets.test.ts`, `test/unit/dotnetProvider.test.ts`. Create fixture `test/fixtures/SharedProps/` (`Directory.Build.props`, `Api/Api.csproj`, `Api/appsettings.json`).

**Produces:** `findUserSecretsId(fs: FileSystem, projectFile: string): Promise<{ id?: string; diagnostics: Diagnostic[]; watchPaths: string[] }>`

- [ ] Failing tests: project file wins and no props is read; nearest props wins; empty element in the project file stops the lookup; comment ignored; `$(MSBuildProjectName)` expands; other `$(...)` gives an info and no id; unreadable ancestor skipped; every candidate up to the one found is watched.
- [ ] Implement, run `npx vitest run test/unit/userSecrets.test.ts test/unit/dotnetProvider.test.ts`, commit.

### Task 2: Switch mappings

**Files:** Create `src/dotnet/settings.ts`, `test/unit/dotnetSettings.test.ts`. Modify `src/sources/commandLine.ts`, `src/dotnet/dotnetProvider.ts`, `src/dotnet/ecosystem.ts`, `package.json`, `test/unit/settings.test.ts`, `test/unit/commandLine.test.ts`.

**Produces:** `parseCommandLineArgs(args: string, switchMappings?: Record<string, string>)`; `readDotnetSettings(source: SettingsSource): DotnetSettings` with `switchMappings`, `hostEnvVars`, `userSecrets`, `diagnostics`.

- [ ] Failing tests: the four verified forms, case-insensitive match, missing value, unmapped short switch still unsupported; invalid setting entries skipped with a warning.
- [ ] Implement, run the unit suite, commit.

### Task 3: Host variables and user secrets toggle

**Files:** Modify `src/sources/envVars.ts`, `src/dotnet/dotnetProvider.ts`, `src/engine/types.ts`, `package.json`. Test `test/unit/envVars.test.ts`, `test/unit/dotnetProvider.test.ts`.

**Produces:** `hostEnvVarEntries(vars: Record<string, string>): LayerEntry[]`, `ASPNETCORE_` entries first, then `DOTNET_`.

- [ ] Failing tests: layer is lowest, ordering, `ASPNETCORE__X` skipped, profile beats OS, `osEnv.mode: none` leaves only profile variables, masking, both toggles off.
- [ ] Implement, run the unit suite, commit.

### Task 4: Integration test and docs

**Files:** Create `test/integration/dotnetGaps.test.ts`. Modify `README.md`, `CHANGELOG.md`, `docs/ARCHITECTURE.md`.

- [ ] Open `SharedProps/Api` and `WebApp` in the extension host and assert each feature. Run `npm run test:integration`.
- [ ] Update the docs, remove the closed items from the limitations list, commit.
