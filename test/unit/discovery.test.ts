import { describe, it, expect } from 'vitest';
import { applyDefaultEnvironment, excludeGlob, isIgnoredBelowRoot, isIncluded, resolveIgnored } from '../../src/discovery';
import type { ProjectDescription, ProjectInfo } from '../../src/provider';

/** Builds a project named after its directory. */
function project(name: string, dir: string): ProjectInfo {
  return { id: dir, name, dir, projectFile: `${dir}/x`, kind: 'python' };
}

/** Builds a description offering the given environments and preselecting the first. */
function description(environments: string[], profile?: string): ProjectDescription {
  return {
    profiles: profile ? [profile] : [],
    environments,
    profileEnvironments: {},
    defaultSelection: { ...(profile ? { profile } : {}), environment: environments[0] },
    mergeLabel: '',
    envVarSeparator: '__',
    watchGlobs: [],
  };
}

describe('resolveIgnored', () => {
  /** Validates that an unset (empty) setting keeps the ecosystem's own defaults, so nothing changes out of the box. */
  it('returns the ecosystem defaults when the setting is empty', () => {
    expect(resolveIgnored([], ['vendor', 'node_modules'])).toEqual(['vendor', 'node_modules']);
  });

  /** Validates that a configured list replaces the defaults entirely, as the setting documents. */
  it('replaces the defaults when the setting has entries', () => {
    expect(resolveIgnored(['dist'], ['vendor', 'node_modules'])).toEqual(['dist']);
  });

  /** Validates that blank entries are dropped instead of producing a `**` glob that excludes everything. */
  it('drops blank entries and falls back to defaults when none are left', () => {
    expect(resolveIgnored(['  ', ''], ['x'])).toEqual(['x']);
    expect(resolveIgnored([' dist ', ''], ['x'])).toEqual(['dist']);
  });

  /** Validates that common path spellings name the folder; otherwise they match nothing yet switch the defaults off. */
  it('strips separators around a name', () => {
    expect(resolveIgnored(['legacy/', 'legacy\\', './legacy', '/legacy', 'app\\legacy'], ['x'])).toEqual(['legacy', 'legacy', 'legacy', 'legacy', 'app/legacy']);
    expect(resolveIgnored(['/'], ['x'])).toEqual(['x']);
  });
});

describe('excludeGlob', () => {
  /** Validates the glob shape handed to `findFiles`. */
  it('joins the folders into one brace glob', () => {
    expect(excludeGlob(['node_modules', '.git'])).toBe('**/{node_modules,.git}/**');
  });

  /** Validates that an empty list excludes nothing rather than emitting an invalid `{}` glob. */
  it('is undefined for an empty list', () => {
    expect(excludeGlob([])).toBeUndefined();
  });

  /**
   * Validates that a name holding glob syntax stays out: an unbalanced brace makes `findFiles` fail, which hides every
   * project, and `[slug]` or `a,b` would hide other folders. Expected: only plain names; the finders check the rest.
   */
  it('leaves out names with glob syntax', () => {
    expect(excludeGlob(['x{', 'y}', '[slug]', 'a,b', 'dist'])).toBe('**/{dist}/**');
    expect(excludeGlob(['[slug]'])).toBeUndefined();
    expect(isIgnoredBelowRoot('/ws/[slug]/api', ['/ws'], ['[slug]'])).toBe(true);
  });
});

describe('isIgnoredBelowRoot', () => {
  /** Validates that an ancestor of the workspace named like an ignored folder does not hide the project. */
  it('ignores segments above the workspace folder', () => {
    expect(isIgnoredBelowRoot('/work/src/repo/api', ['/work/src/repo'], ['src'])).toBe(false);
  });

  /** Validates that a segment below the workspace folder is ignored, case-insensitively. */
  it('ignores a folder below the workspace folder, case-insensitively', () => {
    expect(isIgnoredBelowRoot('/ws/Legacy/api', ['/ws'], ['legacy'])).toBe(true);
  });

  /** Validates that without a workspace folder the whole path counts. */
  it('checks the whole path when no root is given', () => {
    expect(isIgnoredBelowRoot('/a/vendor/b', [], ['vendor'])).toBe(true);
  });
});

describe('isIncluded', () => {
  /** Validates that `.` (the workspace root) also admits nested projects, as the setting documents. */
  it('admits nested projects when the glob is "."', () => {
    expect(isIncluded('/ws/services/api', ['/ws'], ['.'])).toBe(true);
  });

  const roots = ['/ws'];

  /** Validates that only a literal `.` admits everything: a glob that happens to match `.` selects folders by name. */
  it('does not treat a glob matching a dot as the workspace root', () => {
    expect(isIncluded('/ws/api', roots, ['.*'])).toBe(false);
    expect(isIncluded('/ws/.hidden', roots, ['.*'])).toBe(true);
    expect(isIncluded('/ws/My.Api', roots, ['*.*'])).toBe(true);
    expect(isIncluded('/ws/api', roots, ['*.*'])).toBe(false);
  });

  /** Validates that a blank row, as the Settings UI leaves, neither admits everything nor restricts by itself. */
  it('drops blank globs', () => {
    expect(isIncluded('/ws/tools', roots, ['services', ' '])).toBe(false);
    expect(isIncluded('/ws/tools', roots, [''])).toBe(true);
  });

  /** Validates the common spellings of a folder: `./x`, `/x`, `x/`, and the any-depth form, which covers the top level too. */
  it('accepts relative, rooted and any-depth spellings', () => {
    for (const glob of ['./services', '/services', 'services/', '.\\services', '**/services']) {
      expect(isIncluded('/ws/services/api', roots, [glob])).toBe(true);
      expect(isIncluded('/ws/tools', roots, [glob])).toBe(false);
    }
  });

  /** Validates that no globs means no restriction (the default). */
  it('includes everything when no glob is configured', () => {
    expect(isIncluded('/ws/anything/deep', roots, [])).toBe(true);
  });

  /** Validates that a glob matches the workspace-relative directory. */
  it('includes a project whose relative directory matches a glob', () => {
    expect(isIncluded('/ws/services/api', roots, ['services/*'])).toBe(true);
    expect(isIncluded('/ws/tools/cli', roots, ['services/*'])).toBe(false);
  });

  /** Validates that a glob naming a folder also covers the projects below it. */
  it('includes projects below a matching folder', () => {
    expect(isIncluded('/ws/services/api/v2', roots, ['services'])).toBe(true);
  });

  /** Validates that a project at the workspace root is addressed as `.`. */
  it('matches the workspace root as "."', () => {
    expect(isIncluded('/ws', roots, ['.'])).toBe(true);
    expect(isIncluded('/ws', roots, ['services'])).toBe(false);
  });

  /** Validates case-insensitive matching and Windows separators. */
  it('is case-insensitive and accepts backslash paths', () => {
    expect(isIncluded('C:\\ws\\Services\\Api', ['C:\\ws'], ['services/api'])).toBe(true);
  });

  /** Validates that the deepest containing root is used in a multi-root workspace. */
  it('uses the deepest workspace folder containing the project', () => {
    expect(isIncluded('/ws/inner/app', ['/ws', '/ws/inner'], ['app'])).toBe(true);
  });

  /** Validates that a project outside every workspace folder is matched on its full path. */
  it('falls back to the full path outside any workspace folder', () => {
    expect(isIncluded('/other/app', ['/ws'], ['other/app'])).toBe(true);
  });
});

describe('applyDefaultEnvironment', () => {
  const api = project('api', '/ws/api');

  /** Validates that with nothing configured the provider's own default stays. */
  it('leaves the description untouched when nothing is configured', () => {
    const d = description(['Development', 'Production']);
    expect(applyDefaultEnvironment(d, api, '', {})).toBe(d);
  });

  /** Validates the global default applies when the project offers that environment. */
  it('applies the global default environment', () => {
    const out = applyDefaultEnvironment(description(['Development', 'Production']), api, 'Production', {});
    expect(out.defaultSelection).toEqual({ environment: 'Production' });
  });

  /** Validates that the per-project entry beats the global one. */
  it('prefers the per-project entry over the global default', () => {
    const out = applyDefaultEnvironment(description(['Development', 'Production', 'Staging']), api, 'Production', { api: 'Staging' });
    expect(out.defaultSelection.environment).toBe('Staging');
  });

  /** Validates that an environment the project does not offer is ignored, never selecting a layer that cannot exist. */
  it('ignores an environment the project does not offer', () => {
    const d = description(['Development']);
    expect(applyDefaultEnvironment(d, api, 'Production', {})).toBe(d);
  });

  /**
   * Validates that case does not matter: .NET offers `Production`, Node and Python `production`, and one global value
   * must serve both. Expected: the spelling the project offers is selected, an exact match first.
   */
  it('matches the environment case-insensitively and keeps the offered spelling', () => {
    expect(applyDefaultEnvironment(description(['Development', 'Production']), api, 'production', {}).defaultSelection.environment).toBe('Production');
    expect(applyDefaultEnvironment(description(['development', 'PROD', 'prod']), api, 'prod', {}).defaultSelection.environment).toBe('prod');
  });

  /** Validates that a per-project entry for another project does not leak, and the global default still applies. */
  it('applies the global default when the per-project map names another project', () => {
    const out = applyDefaultEnvironment(description(['Development', 'Production']), api, 'Production', { web: 'Development' });
    expect(out.defaultSelection.environment).toBe('Production');
  });

  /** Validates that the preselected profile survives; only the environment changes. */
  it('keeps the default profile', () => {
    const out = applyDefaultEnvironment(description(['Development', 'Production'], 'http'), api, 'Production', {});
    expect(out.defaultSelection).toEqual({ profile: 'http', environment: 'Production' });
  });

  /** Validates that names such as `constructor` cannot reach Object.prototype members. */
  it('does not read inherited properties of the map', () => {
    const d = description(['Development']);
    expect(applyDefaultEnvironment(d, project('constructor', '/ws/c'), '', {})).toBe(d);
  });

  /** Validates that the input description is never mutated. */
  it('does not mutate the input', () => {
    const d = description(['Development', 'Production']);
    applyDefaultEnvironment(d, api, 'Production', {});
    expect(d.defaultSelection.environment).toBe('Development');
  });
});
