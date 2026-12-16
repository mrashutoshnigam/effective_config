# Close known .NET gaps design (issue #15)

## Intent

The .NET panel should show what the application really loads. Four known differences are closed: a `UserSecretsId` set in `Directory.Build.props`, command-line switch mappings, the host's `ASPNETCORE_` / `DOTNET_` variables, and applications that do not load user secrets.

## Verified .NET behavior

Checked with a throwaway .NET 10 application, not taken from memory:

- MSBuild imports only the **nearest** `Directory.Build.props` going up from the project folder. The project file wins over it, and an empty element in the project file clears the id. `$(MSBuildProjectName)` in the props file expands to the project's own name.
- With switch mappings, `-f 1`, `-f=1`, `--feat 2` and `/feat=2` set the mapped key. Switches compare case-insensitively, and `/x` is looked up as `--x`. An unmapped `-z 1` is ignored, and an unmapped `-z=1` throws.
- `WebApplication.CreateBuilder` adds `ASPNETCORE_` variables and then `DOTNET_` variables, with the prefix removed, **below** `appsettings.json`. The prefix matches in any case, `__` becomes `:`, and `ASPNETCORE__X` is not a host variable. The unprefixed environment source also keeps the full names.

## Goals

- `UserSecretsId` falls back to the nearest `Directory.Build.props`, which is watched, as are the places where a nearer one could appear.
- `effectiveConfig.dotnet.switchMappings`: object, default `{}`, e.g. `{"-f": "Feature:Enabled"}`. A switch that does not start with `-`, a switch repeated in another case, and a key that is not a non-empty string are skipped with a warning.
- `effectiveConfig.dotnet.hostEnvVars`: boolean, default `true`. Adds the lowest layer, kind `envHost`, from the OS variables the OS layer shows and the launch profile's variables.
- `effectiveConfig.dotnet.userSecrets`: boolean, default `true`. `false` drops the layer, its file watches and its messages.
- The three settings have `resource` scope, like the Compose and Helm ones.

## Non-goals

- MSBuild evaluation: `Condition`, explicit `<Import>` chains, `Directory.Build.targets`, and properties other than `$(MSBuildProjectName)`. An id using another property gives an info message instead of a wrong path.
- `/x=1` and `key=value` arguments without a mapping, which .NET accepts and the panel still reports as unsupported.

## Approaches considered

1. **What the prefix toggle controls.** (a) The layer of stripped keys, which fixes an inaccuracy. (b) Showing or hiding the prefixed variables, which `effectiveConfig.osEnv.exclude` already does for OS variables. The user chose (a).
2. **Where `UserSecretsId` comes from.** (a) Read the files as text. (b) Run `dotnet msbuild -getProperty:UserSecretsId`, which is exact but runs project code and needs the SDK. The extension promises that nothing is built or run, so (a).

## Left to the builder

Names of helpers, exact message wording and the fixture layout.
