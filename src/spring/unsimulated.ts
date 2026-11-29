import { canonicalKey, INDEX_PATTERN, parsePropertyName } from './springKeys';

/** A Spring key whose effect this simulation does not follow, so it is reported once as a note. */
export interface UnsimulatedKey {
  /** Display name used in the note, e.g. `spring.config.import`. */
  display: string;
  /** Canonical key as produced by {@link canonicalKey}, e.g. `spring:config:import`. */
  canonical: string;
  /** Environment variable form: lower case with underscores removed, e.g. `springconfigimport`. */
  envForm: string;
  /** True when keys nested below it also count; false when only the key itself or `key[0]`, `key[1]`, ... do. */
  nested: boolean;
  /** True when a config file document can set it (otherwise only the environment and command line can). */
  inDocuments: boolean;
  /** The note text; never contains a value. */
  message: string;
}

/**
 * Builds the table entry of a key that redirects config data loading.
 * @param display Property name with dots and dashes.
 * @returns The key.
 */
function redirect(display: string): UnsimulatedKey {
  return {
    display,
    canonical: canonicalKey(parsePropertyName(display)),
    envForm: display.replace(/[.-]/g, ''),
    nested: true,
    inDocuments: true,
    message: `${display} is not simulated; the files it points to are not loaded`,
  };
}

/** Keys this simulation does not follow. */
export const UNSIMULATED_KEYS: readonly UnsimulatedKey[] = [
  redirect('spring.config.import'),
  redirect('spring.config.location'),
  redirect('spring.config.additional-location'),
  redirect('spring.config.name'),
  {
    display: 'spring.profiles',
    canonical: 'spring:profiles',
    envForm: 'springprofiles',
    nested: false,
    inDocuments: true,
    message: 'spring.profiles is not simulated; it is the pre-2.4 way to gate a document, use spring.config.activate.on-profile',
  },
  {
    display: 'SPRING_APPLICATION_JSON',
    canonical: 'spring:application:json',
    envForm: 'springapplicationjson',
    nested: true,
    inDocuments: false,
    message: 'SPRING_APPLICATION_JSON is not simulated; its properties are not shown',
  },
];

/**
 * Tells whether a canonical key is the given key or below it.
 * @param canonical Canonical key of an entry.
 * @param key The unsimulated key.
 * @returns True when equal, indexed (`key[0]`), or nested below it when the key allows nesting.
 */
function matchesCanonical(canonical: string, key: UnsimulatedKey): boolean {
  if (canonical === key.canonical) {
    return true;
  }
  if (!canonical.startsWith(`${key.canonical}:`)) {
    return false;
  }
  return key.nested || INDEX_PATTERN.test(canonical.slice(key.canonical.length + 1));
}

/**
 * Finds the unsimulated key a property set in a config document, system property or command line names.
 * @param segments Raw key segments.
 * @param documentsOnly True to consider only keys that a config document can set.
 * @returns The key, or undefined.
 */
export function unsimulatedPropertyKey(segments: readonly string[], documentsOnly = false): UnsimulatedKey | undefined {
  const canonical = canonicalKey(segments);
  return UNSIMULATED_KEYS.find((k) => (!documentsOnly || k.inDocuments) && matchesCanonical(canonical, k));
}

/**
 * Finds the unsimulated key an environment variable names (`SPRING_CONFIG_IMPORT`,
 * `SPRING_CONFIG_ADDITIONAL_LOCATION`, `SPRING_CONFIG_IMPORT_0`, ...).
 * @param name Environment variable name.
 * @returns The key, or undefined.
 */
export function unsimulatedEnvKey(name: string): UnsimulatedKey | undefined {
  const squeezed = name.toLowerCase().replace(/_/g, '');
  return UNSIMULATED_KEYS.find((k) => squeezed === k.envForm || (squeezed.startsWith(k.envForm) && INDEX_PATTERN.test(squeezed.slice(k.envForm.length))));
}
