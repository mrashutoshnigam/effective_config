# Helm values and Kubernetes container env — design

Ticket: [#9 E5: Kubernetes / Helm values support](https://github.com/mrashutoshnigam/effective_config/issues/9). Depends on #4 (ecosystem registry) and #5 (YAML parser with provenance), both merged.

## Intent

Two questions developers answer by hand today: "which value does my chart actually get for `image.tag` once `values-prod.yaml` and `--set` are applied?" and "which environment does this container receive from `env` and its ConfigMaps and Secrets?". Show the answer with the winner and the override chain of every value, without running Helm or a cluster.

## Goals

- **`[Helm]` ecosystem** (`src/helm/`): a folder holding `Chart.yaml`. Layers, lowest priority first: the chart's `values.yaml`, the values file picked in the environment dropdown (`-f`), the files in `effectiveConfig.helm.valueFiles` (more `-f`, in order), then `effectiveConfig.helm.set` (`--set`, in order).
- **Helm merge semantics**: maps merge key by key; anything else (arrays, scalars, a map over a non-map and the reverse) replaces the whole lower value. `null` in an override deletes the key. Arrays therefore replace and do not merge by index as in .NET.
- **`[K8s]` ecosystem** (`src/kubernetes/`): a folder holding a static workload manifest (Deployment, StatefulSet, DaemonSet, ReplicaSet, Job, CronJob, Pod). The profile picker lists containers (`Deployment/web › app`, init containers as `› init:name`). Layers, lowest priority first: each `envFrom` source in order (ConfigMap or Secret, with its `prefix`), then `env` in order, as the kubelet builds it.
- `env[].valueFrom` `configMapKeyRef` and `secretKeyRef` resolved from manifests in the same folder (namespace-aware); `fieldRef` / `resourceFieldRef` shown as a descriptive placeholder. `$(VAR)` expansion of `env` values against earlier variables, `$$` escaping, unresolved references left as written, as the kubelet does.
- Secrets: `data` base64-decoded, `stringData` wins over `data`. Secret layers are sensitive, so their values are masked.

## Non-goals

- Helm template rendering, `values.schema.json`, subchart and `global` value propagation, `--set-string`, `--set-file`, `--set-json`, `--set-literal`, `--reuse-values`.
- Templated manifests (any file containing `{{`), kustomize overlays and patches, resources in other folders, cluster lookups, Downward API values.

## Anti-goals

- No diagnostic quotes a value; Secret values never appear outside masked entries.
- Manifests and values files are untrusted: parsing goes through `parseYamlLayer` and its expansion limits; discovery skips large files and caps the number of files read.
- The shared merge engine stays unchanged. Helm replace semantics are applied by the provider before the layers reach it.

## Decisions (builder's calls; the user chose "dive in")

- **Array replace in the provider.** The engine merges flattened keys, so arrays would merge by index. The Helm provider records each layer's shape per key (map, sequence, scalar, null) and, from the top layer down, drops lower-layer entries under any key where the higher layer is not a map, or where the lower layer is not a map. Dropped values are not in the override chain; one info diagnostic per replaced key names the layer that replaced it and notes the difference from .NET. `parseYamlLayer` gains `collections` (key and kind of every mapping and sequence) for this.
- **`null` deletes.** Helm documents that setting a key to `null` in an override removes it. Applied to every layer above `values.yaml`; a `null` in `values.yaml` itself stays as an empty value.
- **`--set` syntax.** A subset of Helm's `strvals`: `a.b=c`, comma-separated pairs, `\,` `\.` `\=` escapes, `{x,y}` lists, `name[0]` indexes. All `--set` entries form one layer built the way Helm parses them into one map, so `a[0]=x` then `a[1]=y` give a two-item list that still replaces the chart's list.
- **Key display.** Helm keys are written dotted with `[n]` indexes (`image.tag`, `tolerations[0].key`), via a new `helm` key style. Keys merge case-insensitively, as in every ecosystem; `image` and `Image` collapse (documented).
- **Environment dropdown.** Helm: `values.yaml` (chart defaults only), then every `values-*.yaml` / `values.*.yaml` in the chart folder. K8s: a single `manifests` entry; namespaces are taken from the manifests.
- **K8s discovery.** `**/*.{yaml,yml}` outside `node_modules` and `.git`, capped at 2000 files and 1 MiB per file; a file counts when it is not templated and has a top-level `kind:` of a workload. One project per folder. All `*.yaml` / `*.yml` files of that folder are read for ConfigMaps and Secrets.
- **Missing references.** A missing ConfigMap, Secret or key is an error (the pod would not start) unless `optional: true`, which gives an info.

## Approaches considered

1. **Provider-side replace over the shared engine (picked).** Keeps the engine and host untouched; replaced values leave the override chain but an info marks each replacement.
2. **Teach the engine a per-layer "replaces subtree" flag.** Could keep replaced values in the chain, but changes the engine contract for every ecosystem for one consumer.
3. **Shell out to `helm template` / `kubectl`.** Exact, but needs the binaries, loses line provenance and runs tools against untrusted workspaces. Rejected, as for Compose.
