# Compare two environments design (issue #17)

## Intent

Answer "what is different in Production?" without reading two panels side by side.

## Goals

- A **Compare** button in the toolbar. The current selection is the left side. The right side has its own profile and environment pickers, because in Compose and Kubernetes the profile is the service or container.
- Only differences are listed: **added** (only on the right), **removed** (only on the left) and **changed**, each with a count and a filter button. The number of unchanged keys is shown.
- Each side shows its value and its source, which opens the file at the line. Search works on key paths and visible values.
- Works for every provider: it compares merge results and knows nothing about languages.
- A key that is sensitive on either side is masked on both, also when it was revealed in the normal view.
- Picking a profile on the right takes that profile's environment, as in the normal pickers. Switching project closes the comparison.
- When only the right side cannot be read, the left view survives and an error names the right side.
- The right side's files are watched too, and nothing is computed while Compare is off.

## Non-goals

- Revealing secrets in the comparison, editing, exporting the difference, comparing two projects.
- A custom environment name on the right side. The listed environments are offered.

## Approaches considered

1. **Comparing secrets.** (a) The issue says by hash. (b) Compare the values inside the extension host and send only "different" to the webview. A hash adds nothing there, and sending one would let a weak secret be guessed. The user approved (b).
2. **Where it is shown.** (a) In the same panel. (b) A second panel next to the first, which needs two selections kept in step. The user approved (a).

## Left to the builder

Names, styling and message wording.
