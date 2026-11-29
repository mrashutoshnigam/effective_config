/**
 * Where Spring Boot looks for `application` and `bootstrap` config files, shared by project discovery,
 * config data loading and the file watchers so they cannot drift apart.
 */

/** Config names, lowest priority first: Spring Cloud's bootstrap context is the parent of the application. */
export const CONFIG_NAMES = ['bootstrap', 'application'] as const;

/** Config file extensions, lowest priority first (`.properties` wins over `.yml` over `.yaml`). */
export const CONFIG_EXTENSIONS = ['yaml', 'yml', 'properties'] as const;

/** The classpath root of a Maven/Gradle project, relative to the project directory. */
export const CLASSPATH_ROOT = ['src', 'main', 'resources'] as const;

/** Name of the `config` folder searched next to the classpath root and the working directory. */
export const CONFIG_FOLDER = 'config';

/**
 * Config locations relative to the project directory, as `/`-separated paths (the empty entry is the
 * directory itself): the classpath root, its `config` folder, the directory and its `config` folder.
 */
export const CONFIG_DIRS: readonly string[] = [
  CLASSPATH_ROOT.join('/'),
  [...CLASSPATH_ROOT, CONFIG_FOLDER].join('/'),
  '',
  CONFIG_FOLDER,
];

/**
 * Matches the name of a config file: `application` or `bootstrap`, an optional `-profile` (no dots or
 * separators), and a `.properties`, `.yml` or `.yaml` extension. Group 2 is the profile with its dash.
 */
export const CONFIG_FILE = /^(application|bootstrap)(-[^./\\]+)?\.(properties|ya?ml)$/i;

/** Matches a profile-specific config file name; group 1 is the profile. */
export const PROFILE_CONFIG_FILE = /^(?:application|bootstrap)-([^./\\]+)\.(?:properties|ya?ml)$/i;

/** Brace list of the extensions for a glob. */
const EXTENSION_GLOB = '{properties,yml,yaml}';

/**
 * Files whose changes rebuild the panel, relative to the project directory: `application` and `bootstrap`
 * files in every location, so a new profile file anywhere reaches the profile picker.
 */
export const WATCH_GLOBS: readonly string[] = [
  `${CLASSPATH_ROOT.join('/')}/**/application*.${EXTENSION_GLOB}`,
  `${CLASSPATH_ROOT.join('/')}/**/bootstrap*.${EXTENSION_GLOB}`,
  `application*.${EXTENSION_GLOB}`,
  `bootstrap*.${EXTENSION_GLOB}`,
  `${CONFIG_FOLDER}/**/application*.${EXTENSION_GLOB}`,
  `${CONFIG_FOLDER}/**/bootstrap*.${EXTENSION_GLOB}`,
];
