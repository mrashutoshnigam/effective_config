import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { memoryFs } from './support/memoryFs';
import { findSpringProjects, ownsSpringFileName, readArtifactId } from '../../src/spring/projectDiscovery';

/** Validates which build files become Spring projects, how they are named and which folders are ignored. */
describe('findSpringProjects', () => {
  /**
   * A Maven build with an application file under `src/main/resources/` is a Spring project.
   * Expected: one project of kind `spring`, identified by its pom.xml and named by its own artifactId.
   */
  it('names a Maven project by its artifactId', async () => {
    const fs = memoryFs({
      '/p/shop/pom.xml': '<project><parent><artifactId>starter-parent</artifactId></parent><artifactId>shop</artifactId></project>',
      '/p/shop/src/main/resources/application.yml': 'a: 1',
    });
    expect(await findSpringProjects(['/p/shop/pom.xml'], ['/p'], fs)).toEqual([
      { id: '/p/shop/pom.xml', name: 'shop', dir: '/p/shop', projectFile: '/p/shop/pom.xml', kind: 'spring' },
    ]);
  });

  /**
   * Without a pom artifactId the directory name is used; `config/application.properties` counts as a config
   * location, and a build file with no application/bootstrap file in the four locations is not a project.
   * Expected: only the Gradle project with config is returned, named by its directory.
   */
  it('names a Gradle project by directory and ignores builds without config', async () => {
    const fs = memoryFs({
      '/p/svc/build.gradle.kts': '',
      '/p/svc/config/application.properties': 'a=1',
      '/p/lib/build.gradle': '',
      '/p/lib/src/main/java/application.yml': 'a: 1',
    });
    const projects = await findSpringProjects(['/p/svc/build.gradle.kts', '/p/lib/build.gradle'], ['/p'], fs);
    expect(projects.map((x) => [x.name, x.kind])).toEqual([['svc', 'spring']]);
  });

  /**
   * Each of the four config locations (resources, resources/config, the directory, its config folder) and
   * `bootstrap.*` files qualify a project.
   * Expected: all four directories are discovered.
   */
  it('accepts every config location and bootstrap files', async () => {
    const fs = memoryFs({
      '/p/a/build.gradle': '',
      '/p/a/src/main/resources/config/application.yaml': '',
      '/p/b/build.gradle': '',
      '/p/b/application.properties': '',
      '/p/c/build.gradle': '',
      '/p/c/src/main/resources/bootstrap.yml': '',
      '/p/d/build.gradle': '',
      '/p/d/config/application-dev.yml': '',
    });
    const projects = await findSpringProjects(['/p/a/build.gradle', '/p/b/build.gradle', '/p/c/build.gradle', '/p/d/build.gradle'], ['/p'], fs);
    expect(projects.map((x) => x.name)).toEqual(['a', 'b', 'c', 'd']);
  });

  /**
   * In a multi-module build only modules with config are projects.
   * Expected: the config-less parent is skipped; api and worker are returned, sorted by name.
   */
  it('yields one project per configured module', async () => {
    const fs = memoryFs({
      '/p/pom.xml': '<project><artifactId>parent</artifactId></project>',
      '/p/worker/pom.xml': '<project><artifactId>worker</artifactId></project>',
      '/p/worker/src/main/resources/application.yml': '',
      '/p/api/pom.xml': '<project><artifactId>api</artifactId></project>',
      '/p/api/src/main/resources/application.properties': '',
    });
    const projects = await findSpringProjects(['/p/pom.xml', '/p/worker/pom.xml', '/p/api/pom.xml'], ['/p'], fs);
    expect(projects.map((x) => x.name)).toEqual(['api', 'worker']);
  });

  /**
   * When several build files share a directory the preference is pom.xml, then build.gradle.kts, then build.gradle,
   * and the directory still yields a single project.
   * Expected: one project identified by pom.xml, or by build.gradle.kts when no pom is present.
   */
  it('prefers pom.xml over Gradle files in one directory', async () => {
    const fs = memoryFs({ '/p/x/pom.xml': '', '/p/x/build.gradle': '', '/p/x/build.gradle.kts': '', '/p/x/application.yml': '' });
    const projects = await findSpringProjects(['/p/x/build.gradle', '/p/x/build.gradle.kts', '/p/x/pom.xml'], ['/p'], fs);
    expect(projects.map((x) => x.id)).toEqual(['/p/x/pom.xml']);
    const gradle = await findSpringProjects(['/p/x/build.gradle', '/p/x/build.gradle.kts'], ['/p'], fs);
    expect(gradle.map((x) => x.id)).toEqual(['/p/x/build.gradle.kts']);
  });

  /**
   * Build outputs and dependency folders contain copies of build files that are not projects.
   * Expected: markers under target, node_modules, build, .gradle, bin or out are skipped.
   */
  it('skips ignored folders', async () => {
    const markers = ['target', 'node_modules', 'build', '.gradle', 'bin', 'out'].map((d) => `/p/app/${d}/pom.xml`);
    const files: Record<string, string> = {};
    for (const m of markers) {
      files[m] = '';
      files[m.replace('pom.xml', 'application.yml')] = '';
    }
    expect(await findSpringProjects(markers, ['/p'], memoryFs(files))).toEqual([]);
  });

  /**
   * Only folders below the workspace root count as ignored: a workspace living under a folder named `build`
   * or `out` must still work, while ignored folders inside the workspace stay excluded.
   * Expected: the project under `/home/me/build/app` is found; `/home/me/build/app/target/pom.xml` is not;
   * with no containing root every segment is checked, so the project is skipped.
   */
  it('ignores only folders below the workspace root', async () => {
    const fs = memoryFs({
      '/home/me/build/app/pom.xml': '',
      '/home/me/build/app/application.yml': '',
      '/home/me/build/app/target/pom.xml': '',
      '/home/me/build/app/target/application.yml': '',
    });
    const markers = ['/home/me/build/app/pom.xml', '/home/me/build/app/target/pom.xml'];
    expect((await findSpringProjects(markers, ['/home/me/build/app'], fs)).map((x) => x.id)).toEqual(['/home/me/build/app/pom.xml']);
    expect(await findSpringProjects(markers, ['/elsewhere'], fs)).toEqual([]);
  });
});

/** Validates reading the project's own artifactId from a pom: parent handling, comments, limits. */
describe('readArtifactId', () => {
  /**
   * The project's own artifactId must be returned, not the one inside `<parent>`.
   * Expected: `child` for a pom with a parent block first; undefined when only the parent has one.
   */
  it('skips the parent artifactId', () => {
    expect(readArtifactId('<project><parent><groupId>g</groupId><artifactId>p</artifactId></parent><artifactId> child </artifactId></project>')).toBe('child');
    expect(readArtifactId('<project><parent><artifactId>p</artifactId></parent></project>')).toBeUndefined();
  });

  /**
   * Many unclosed `<parent>` tags must not cause quadratic scanning. Expected: 20,000 of them are
   * processed in under 200 ms and the project's own artifactId is still found.
   */
  it('stays linear on many unclosed parent tags', () => {
    const pom = `<project>${'<parent>'.repeat(20000)}<artifactId>x</artifactId></project>`;
    const started = performance.now();
    expect(readArtifactId(pom)).toBe('x');
    expect(performance.now() - started).toBeLessThan(200);
  });

  /**
   * Comments are removed before parents, so a commented-out `<parent>` or a `</parent>` inside a comment
   * does not swallow the project's own artifactId. Expected: `me` in both cases.
   */
  it('handles commented-out parent tags', () => {
    expect(readArtifactId('<project><!-- <parent><artifactId>old</artifactId></parent> --><artifactId>me</artifactId></project>')).toBe('me');
    expect(readArtifactId('<project><parent><!-- </parent> --><artifactId>p</artifactId></parent><artifactId>me</artifactId></project>')).toBe('me');
  });

  /**
   * A pom over 1 MiB is ignored. Expected: undefined, so discovery falls back to the directory name.
   */
  it('ignores poms over 1 MiB', () => {
    expect(readArtifactId(`<project><artifactId>big</artifactId>${' '.repeat(1024 * 1024)}</project>`)).toBeUndefined();
  });
});

/** Validates which file names the Spring ecosystem claims for watching and menus. */
describe('ownsSpringFileName', () => {
  /**
   * Spring application/bootstrap configs and build files belong to a Spring project; other ecosystems' files do not.
   * Expected: true for the Spring names, false for appsettings.json and compose.yaml.
   */
  it('recognizes Spring file names only', () => {
    for (const n of ['application.yml', 'application-dev.properties', 'bootstrap.yaml', 'pom.xml', 'build.gradle.kts', 'build.gradle', 'Application.YML']) {
      expect(ownsSpringFileName(n), n).toBe(true);
    }
    for (const n of ['appsettings.json', 'compose.yaml', 'application.json', 'applications.yml']) {
      expect(ownsSpringFileName(n), n).toBe(false);
    }
  });

  /**
   * The file-name rule is exactly Spring's `application(-profile)?.ext`, the same as the `package.json` menu
   * `when` clauses. Expected: names with extra dots or text between the base name and the extension are rejected.
   */
  it('rejects names Spring would not load', () => {
    for (const n of ['application-a.b.yml', 'application-.yml', 'applicationfoo.yml', 'application.dev.yml', 'bootstrap-x.test.properties']) {
      expect(ownsSpringFileName(n), n).toBe(false);
    }
  });

  /**
   * The menu `when` regexes in `package.json` use the same file-name rule as {@link ownsSpringFileName}.
   * Expected: both menus contain the tightened application and bootstrap patterns and no loose `application.*`.
   */
  it('keeps the package.json menu patterns in step', () => {
    const pkg = JSON.parse(readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8')) as { contributes: { menus: Record<string, Array<{ when: string }>> } };
    for (const menu of ['explorer/context', 'editor/title']) {
      const when = pkg.contributes.menus[menu][0].when;
      expect(when).toContain('/^application(-[^.]+)?\\.(properties|ya?ml)$/i');
      expect(when).toContain('/^bootstrap(-[^.]+)?\\.(properties|ya?ml)$/i');
      expect(when).not.toContain('application.*');
    }
  });
});
