import { describe, it, expect } from 'vitest';
import { findComposeProjects } from '../../src/compose/projectDiscovery';
import { findViperProjects } from '../../src/go/projectDiscovery';
import { findNodeProjects } from '../../src/node/projectDiscovery';
import { findPythonProjects } from '../../src/python/projectDiscovery';
import { findSpringProjects } from '../../src/spring/projectDiscovery';
import type { FileSystem } from '../../src/sources/fileSystem';
import { memoryFs } from './support/memoryFs';

/** A file system listing fixed directories, for finders that only list a directory. */
function dirs(listing: Record<string, string[]>): FileSystem {
  return {
    readFile: async () => undefined,
    listDir: async (d: string) => listing[d.replace(/\\/g, '/')] ?? [],
    exists: async () => false,
  } as unknown as FileSystem;
}

const VIPER_MOD = 'module x\n\nrequire github.com/spf13/viper v1.19.0\n';

describe('custom ignored folders in the project finders', () => {
  /**
   * Validates that a configured list replaces the ecosystem default: `vendor` is no longer ignored for Go,
   * while the newly listed `legacy` is. Expected: the vendored module is found, the legacy one is not.
   */
  it('go: a custom list replaces the default list', async () => {
    const fs = memoryFs({ '/ws/vendor/a/go.mod': VIPER_MOD, '/ws/legacy/b/go.mod': VIPER_MOD });
    const markers = ['/ws/vendor/a/go.mod', '/ws/legacy/b/go.mod'];
    expect((await findViperProjects(markers, fs)).map((p) => p.name)).toEqual(['b']);
    expect((await findViperProjects(markers, fs, ['legacy'])).map((p) => p.name)).toEqual(['a']);
  });

  /** Validates that matching is case-insensitive, so `Legacy` in settings ignores a `legacy` folder. */
  it('compose: folder names match case-insensitively', () => {
    const markers = ['/ws/legacy/compose.yaml', '/ws/app/compose.yaml'];
    expect(findComposeProjects(markers, ['Legacy']).map((p) => p.name)).toEqual(['app']);
  });

  /** Validates that the default list is unchanged when no list is passed. */
  it('compose: the default list still ignores node_modules', () => {
    expect(findComposeProjects(['/ws/node_modules/x/compose.yaml', '/ws/app/compose.yaml']).map((p) => p.name)).toEqual(['app']);
  });

  /** Validates Node discovery honours the list below the workspace root only. */
  it('node: a custom list ignores listed folders and un-ignores node_modules', async () => {
    const fs = dirs({ '/ws/dist/x': ['package.json', '.env'], '/ws/node_modules/y': ['package.json', '.env'] });
    const markers = ['/ws/dist/x/package.json', '/ws/node_modules/y/package.json'];
    expect((await findNodeProjects(markers, ['/ws'], fs, ['dist'])).map((p) => p.name)).toEqual(['y']);
  });

  /** Validates Python discovery honours the list; `.venv` is found once it is no longer listed. */
  it('python: a custom list replaces the default list', async () => {
    const fs = dirs({ '/ws/.venv/x': ['requirements.txt', '.env'], '/ws/gen/y': ['requirements.txt', '.env'] });
    const markers = ['/ws/.venv/x/requirements.txt', '/ws/gen/y/requirements.txt'];
    expect((await findPythonProjects(markers, ['/ws'], fs, ['gen'])).map((p) => p.name)).toEqual(['x']);
  });

  /** Validates Spring discovery honours the list; `build` is found once it is no longer listed. */
  it('spring: a custom list replaces the default list', async () => {
    const pom = '<project><artifactId>app</artifactId></project>';
    const fs = memoryFs({
      '/ws/build/a/pom.xml': pom,
      '/ws/build/a/src/main/resources/application.yml': 'a: 1',
      '/ws/gen/b/pom.xml': pom,
      '/ws/gen/b/src/main/resources/application.yml': 'a: 1',
    });
    const markers = ['/ws/build/a/pom.xml', '/ws/gen/b/pom.xml'];
    expect((await findSpringProjects(markers, ['/ws'], fs, ['gen'])).map((p) => p.dir)).toEqual(['/ws/build/a']);
  });

  /** Validates that a workspace opened below a folder named like an ignored one still finds its projects. */
  it('go: an ancestor of the workspace named like an ignored folder does not hide projects', async () => {
    const fs = memoryFs({ '/work/src/repo/go.mod': VIPER_MOD });
    const markers = ['/work/src/repo/go.mod'];
    expect(await findViperProjects(markers, fs, ['src'])).toEqual([]);
    expect((await findViperProjects(markers, fs, ['src'], ['/work/src/repo'])).map((p) => p.name)).toEqual(['repo']);
  });

  /** Validates the same for a synchronous finder (Compose shares the check with Rails, Laravel, Rust, Helm and Kubernetes). */
  it('compose: only folders below the workspace count', () => {
    const markers = ['/work/src/repo/compose.yaml', '/work/src/repo/src/compose.yaml'];
    expect(findComposeProjects(markers, ['src'], ['/work/src/repo']).map((p) => p.dir)).toEqual(['/work/src/repo']);
  });
});
