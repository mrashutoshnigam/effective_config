# Architecture

How Effective Config Viewer turns a project's files into the merged view. Nothing is built or run: each ecosystem provider reproduces its framework's loading rules and hands ordered layers to a shared pipeline.

- [Overview](#overview)
- [.NET](#net)
- [Python](#python)
- [Node](#node)
- [Docker Compose](#docker-compose)
- [Helm](#helm)
- [Kubernetes](#kubernetes)
- [Laravel and Rails](#laravel-and-rails)
- [Go (Viper) and Rust (config-rs)](#go-viper-and-rust-config-rs)

Each section also links to styled HTML versions of its diagrams. The links open them through [htmlpreview.github.io](https://htmlpreview.github.io/), a third-party service.

## Overview

Styled version: [architecture](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/architecture.html).

```mermaid
flowchart LR
    command["Show command<br/>extension.ts"] --> registry["Ecosystem registry<br/>hostEcosystems.ts"]
    registry -->|project| host["ConfigPanel<br/>VS Code host"]
    host --> session["PanelSession<br/>no VS Code API"]
    session -->|selection| provider["ConfigProvider<br/>one per ecosystem"]
    files[("Project files<br/>and OS variables")] --> readers["Source readers<br/>src/sources"]
    readers --> provider
    provider -->|ordered layers| engine["Merge engine<br/>src/engine"]
    engine -->|merged tree| session
    session -->|masked view state| host
    host -->|postMessage| webview["Webview<br/>src/webview"]
    webview -. user actions .-> host
    files -. file change .-> host
```

Layers are ordered lowest priority first, so the last layer defining a key wins. Before the merge, `PanelSession` marks every layer read from a secret-named file as sensitive (`src/sources/secretFiles.ts`), so providers do not check file names for their layers. Secret values reach the webview as `null` until you reveal them one at a time.

While comparing, `PanelSession` builds and merges a second selection with the same provider, and `src/engine/diff.ts` lists the keys that differ. Their secret values never reach the webview, revealed or not.

The gap report works the same way: while it is open, `PanelSession` builds every listed environment, and `src/engine/gaps.ts` applies the rules. A provider may implement `readTemplate` to declare the keys every environment should set, such as `.env.example`. Rows carry key names and sources, never values.

The sections below show which files each provider reads and which module processes them. For the full precedence rules, see [How the merge works](../README.md#how-the-merge-works).

## .NET

Styled versions: [data flow](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/config-flow/dotnet.html) · [precedence](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/config-layers/dotnet.html).

```mermaid
flowchart LR
    subgraph inputs["Project files and machine"]
        csproj["*.csproj"]
        props["Directory.Build.props"]
        json["appsettings*.json"]
        secrets["secrets.json"]
        launch["Properties/launchSettings.json"]
        os["OS environment"]
    end
    subgraph provider["DotnetProvider (dotnetProvider.ts)"]
        secretsId["userSecrets.ts<br/>read id, locate secrets.json"]
        jsonFiles["fileLayers.ts + jsonLayer.ts<br/>JSON file layers"]
        secretsLayer["jsonLayer.ts<br/>User Secrets layer"]
        profile["launchSettings.ts + commandLine.ts<br/>profile variables and arguments"]
        env["envVars.ts<br/>filter OS variables, strip host prefixes"]
    end
    csproj --> discovery["Discovery<br/>ecosystem.ts"]
    discovery -->|project| provider
    csproj --> secretsId
    props -. when the project has no id .-> secretsId
    secretsId --> secretsLayer
    json --> jsonFiles
    secrets -. Development only .-> secretsLayer
    launch --> profile
    os --> env
    provider -->|layers| merge["Merge engine"]
    merge --> panel["Panel"]
```

- **Discovery:** a `.csproj` whose folder holds `appsettings.json`.
- **Environment:** the launch profile preselects it; `environments.ts` lists the choices from file names.
- **Order, lowest first:** host variables (`ASPNETCORE_*`, `DOTNET_*` without the prefix), `appsettings.json`, `appsettings.{Env}.json`, `appsettings.secrets.json`, User Secrets, OS variables, profile variables, command-line arguments.

## Python

Styled versions: [data flow](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/config-flow/python.html) · [precedence](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/config-layers/python.html).

```mermaid
flowchart LR
    subgraph inputs["Project files and machine"]
        marker["Marker file<br/>pyproject.toml and others"]
        dotenv[".env files"]
        launch[".vscode/launch.json"]
        envFile["envFile"]
        os["OS environment"]
    end
    subgraph provider["PythonProvider (pythonProvider.ts)"]
        fileLayers["fileLayers.ts + dotenv.ts<br/>env file layers"]
        launchJson["launchJson.ts<br/>debug profiles"]
        envFileLayer["dotenv.ts<br/>envFile layer"]
        base["dotenvProviderBase.ts<br/>expansion and OS filter"]
    end
    marker --> discovery["Discovery<br/>projectDiscovery.ts"]
    discovery -->|project| provider
    dotenv --> fileLayers
    launch --> launchJson
    launchJson -. path, if set .-> envFile
    envFile -.-> envFileLayer
    os --> base
    provider -->|layers| merge["Merge engine"]
    merge --> panel["Panel"]
```

- **Discovery:** a folder with a marker file and a `.env` or `.env.*` file. A workspace root holding only `.env` can be a fallback project.
- **Order, lowest first:** `.env`, `.env.{env}`, `.env.local`, `.env.{env}.local`, OS variables, profile `envFile`, profile `env`.
- **`effectiveConfig.python.fileOverridesOs`:** moves the `.env` files above the OS variables and both profile layers.

## Node

Styled versions: [data flow](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/config-flow/node.html) · [precedence](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/config-layers/node.html).

```mermaid
flowchart LR
    subgraph inputs["Project files and machine"]
        manifest["package.json"]
        dotenv[".env files"]
        os["OS environment"]
    end
    subgraph provider["NodeProvider (nodeProvider.ts)"]
        presets["presets.ts<br/>file order, mode, client prefix"]
        fileLayers["fileLayers.ts + dotenv.ts<br/>env file layers"]
        base["dotenvProviderBase.ts<br/>expansion and OS filter"]
    end
    manifest --> discovery["Discovery<br/>projectDiscovery.ts"]
    discovery -->|project| provider
    manifest -->|dependencies| presets
    presets -->|file patterns| fileLayers
    dotenv --> fileLayers
    os --> base
    provider -->|layers| merge["Merge engine"]
    merge --> panel["Panel"]
```

- **Discovery:** a folder with `package.json` and a `.env` or `.env.*` file, outside `node_modules`.
- **Framework:** detected from `package.json` on every rebuild, or forced with `effectiveConfig.node.framework`.
- **Order:** depends on the framework. OS variables always win.

## Docker Compose

Styled versions: [data flow](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/config-flow/compose.html) · [precedence](https://htmlpreview.github.io/?https://github.com/mrashutoshnigam/effective_config/blob/main/docs/config-layers/compose.html).

```mermaid
flowchart LR
    subgraph inputs["Project files and machine"]
        selected["Selected env file"]
        os["OS environment"]
        compose["Compose files"]
        envFiles["env_file entries"]
    end
    subgraph provider["ComposeProvider (composeProvider.ts)"]
        scope["composeFiles.ts<br/>interpolation scope, file selection"]
        model["composeModel.ts + yamlLayer.ts<br/>parse and merge the service"]
        envLayers["composeFiles.ts + dotenv.ts<br/>env_file layers"]
        interpolation["interpolation.ts<br/>resolve variables"]
    end
    compose --> discovery["Discovery<br/>projectDiscovery.ts"]
    discovery -->|project| provider
    selected --> scope
    os --> scope
    scope -->|files to load| model
    compose --> model
    model -->|env_file paths| envLayers
    envFiles --> envLayers
    scope --> interpolation
    interpolation --> model
    interpolation --> envLayers
    provider -->|layers| merge["Merge engine"]
    merge --> panel["Panel"]
```

- **Discovery:** one project per folder holding a primary compose file.
- **File selection:** `effectiveConfig.compose.files`, else `COMPOSE_FILE`, else the default file and its override.
- **Order, lowest first:** `env_file` entries, then each file's `environment`, base before override.
- **Scope:** the selected env file and the OS (OS wins) supply variable values. They are not container layers themselves.

## Helm

```mermaid
flowchart LR
    subgraph inputs["Chart files and settings"]
        chart["Chart.yaml"]
        defaults["values.yaml"]
        overlay["Selected values file"]
        files["helm.valueFiles"]
        set["helm.set"]
    end
    subgraph provider["HelmProvider (helmProvider.ts)"]
        yaml["values.ts + yamlLayer.ts<br/>entries and shape per key"]
        strvals["setValues.ts<br/>--set into one map"]
        coalesce["values.ts applyHelmMerge<br/>lists replace, null deletes"]
    end
    chart --> discovery["Discovery<br/>projectDiscovery.ts"]
    discovery -->|project| provider
    defaults --> yaml
    overlay --> yaml
    files --> yaml
    set --> strvals
    yaml --> coalesce
    strvals --> coalesce
    provider -->|layers| merge["Merge engine"]
    merge --> panel["Panel"]
```

- **Discovery:** one project per folder holding `Chart.yaml`.
- **Order, lowest first:** `values.yaml`, the dropdown's values file, `effectiveConfig.helm.valueFiles`, `effectiveConfig.helm.set`.
- **Replace rule:** the engine merges flat keys, so lists would merge by index. `applyHelmMerge` drops lower entries wherever a higher layer is not a map (or the lower one is not), before the layers reach the engine.

## Kubernetes

```mermaid
flowchart LR
    subgraph inputs["Manifest folder"]
        workload["Workload manifests"]
        data["ConfigMaps and Secrets"]
    end
    subgraph provider["KubernetesProvider (kubernetesProvider.ts)"]
        manifests["manifests.ts + yamlLayer.ts<br/>containers and data objects"]
        env["containerEnv.ts<br/>envFrom, env, valueFrom, $(VAR)"]
    end
    workload --> discovery["Discovery<br/>projectDiscovery.ts"]
    discovery -->|project| provider
    workload --> manifests
    data --> manifests
    manifests --> env
    provider -->|layers| merge["Merge engine"]
    merge --> panel["Panel"]
```

- **Discovery:** one project per folder whose YAML holds a static workload (no `{{`), at most 2000 files of up to 1 MiB.
- **Profiles:** one per container, `Kind/name › container`.
- **Order, lowest first:** each `envFrom` source, then `env` in runs of plain and `secretKeyRef` values, so Secret values stay masked.

## Laravel and Rails

Both are thin presets on `DotenvProviderBase` (`src/sources/dotenvProviderBase.ts`), like Node.

- **Laravel** (`src/laravel/`): picks one file per build, `.env.{APP_ENV}` when it exists or `.env`, and adds the simulated shell `APP_ENV` as a process layer above the OS.
- **Rails** (`src/rails/`): the dotenv-rails patterns, without `.env.local` in `test`; the environment comes from the OS only.

## Go (Viper) and Rust (config-rs)

```mermaid
flowchart LR
    subgraph inputs["Module files and machine"]
        files["Config files<br/>JSON, TOML, YAML"]
        os["OS environment"]
        launch[".vscode/launch.json<br/>(Go)"]
    end
    subgraph shared["src/sources"]
        structured["structuredFiles.ts<br/>parse with shapes and lines"]
        replace["structuredValues.ts<br/>applyReplaceMerge"]
    end
    files --> structured
    structured --> provider["ViperProvider / ConfigRsProvider"]
    os --> provider
    launch --> provider
    provider --> replace
    replace -->|layers| merge["Merge engine"]
    merge --> panel["Panel"]
```

- **Viper** (`src/go/`): config file, overlay, `AutomaticEnv` for known keys, launch flags.
- **config-rs** (`src/rust/`): `configFiles` in order, then `Environment::with_prefix`.
- **Shared rule:** maps merge, lists replace (the same `applyReplaceMerge` as Helm, without null deletion).
