import { describe, it, expect } from 'vitest';
import { findUserSecretsId, readUserSecretsId, userSecretsPath } from '../../src/dotnet/userSecrets';
import { memoryFs } from './support/memoryFs';

describe('readUserSecretsId', () => {
  it('extracts and trims the id — returns the text between the tags', () => {
    expect(readUserSecretsId('<Project><PropertyGroup><UserSecretsId> abc-123 </UserSecretsId></PropertyGroup></Project>')).toBe('abc-123');
  });

  it('returns undefined when the element is absent', () => {
    expect(readUserSecretsId('<Project></Project>')).toBeUndefined();
  });

  it('returns an empty id when the element is empty or whitespace — it clears an id set in Directory.Build.props', () => {
    expect(readUserSecretsId('<UserSecretsId>  </UserSecretsId>')).toBe('');
  });

  it('extracts an id spanning multiple lines of csproj — first occurrence wins', () => {
    expect(readUserSecretsId('<A>\n<UserSecretsId>one</UserSecretsId>\n<UserSecretsId>two</UserSecretsId>\n</A>')).toBe('one');
  });
});

describe('userSecretsPath', () => {
  it('builds the %APPDATA% path on win32 — backslash separators', () => {
    expect(userSecretsPath('id', 'win32', { APPDATA: 'C:\\A' }, 'C:\\H')).toBe('C:\\A\\Microsoft\\UserSecrets\\id\\secrets.json');
  });

  it('builds the home-relative lower-case path on linux — forward slashes', () => {
    expect(userSecretsPath('id', 'linux', {}, '/home/u')).toBe('/home/u/.microsoft/usersecrets/id/secrets.json');
  });

  it('uses the same home-relative path on darwin', () => {
    expect(userSecretsPath('id', 'darwin', {}, '/Users/u')).toBe('/Users/u/.microsoft/usersecrets/id/secrets.json');
  });

  it('falls back to home AppData\\Roaming on win32 when APPDATA is unset', () => {
    expect(userSecretsPath('id', 'win32', {}, 'C:\\H')).toBe('C:\\H\\AppData\\Roaming\\Microsoft\\UserSecrets\\id\\secrets.json');
  });
});

describe('findUserSecretsId', () => {
  const CSPROJ = '/repo/src/Api/Api.csproj';
  /** Wraps an id in a minimal MSBuild file. */
  const msbuild = (id: string): string => `<Project><PropertyGroup><UserSecretsId>${id}</UserSecretsId></PropertyGroup></Project>`;
  /** Watch paths with `/` separators, so assertions hold on every platform. */
  const slashes = (paths: string[]): string[] => paths.map((p) => p.replace(/\\/g, '/'));

  /** Validates that the project file beats the props file. Expected: the project's id, and no props file watched. */
  it('prefers the project file over Directory.Build.props', async () => {
    const r = await findUserSecretsId(memoryFs({ [CSPROJ]: msbuild('own'), '/repo/Directory.Build.props': msbuild('shared') }), CSPROJ);
    expect(r).toEqual({ id: 'own', diagnostics: [], watchPaths: [] });
  });

  /** Validates MSBuild's rule that only the nearest props file is imported, even when it has no id. */
  it('uses only the nearest Directory.Build.props', async () => {
    const files = { [CSPROJ]: '<Project />', '/repo/src/Directory.Build.props': msbuild('inner'), '/repo/Directory.Build.props': msbuild('outer') };
    expect((await findUserSecretsId(memoryFs(files), CSPROJ)).id).toBe('inner');
    expect((await findUserSecretsId(memoryFs({ ...files, '/repo/src/Directory.Build.props': '<Project />' }), CSPROJ)).id).toBeUndefined();
  });

  /** Validates live refresh. Expected: every folder up to the file found is watched, since a nearer file would win; none above it. */
  it('watches each candidate up to the props file it found', async () => {
    const r = await findUserSecretsId(memoryFs({ [CSPROJ]: '<Project />', '/repo/Directory.Build.props': msbuild('shared') }), CSPROJ);
    expect(slashes(r.watchPaths)).toEqual([
      '/repo/src/Api/Directory.Build.props', '/repo/src/Directory.Build.props', '/repo/Directory.Build.props',
    ]);
  });

  /** Validates that an empty element in the project file clears the shared id, as MSBuild does, in both XML spellings. */
  it.each(['<UserSecretsId></UserSecretsId>', '<UserSecretsId />'])('lets the project file clear the id with %s', async (element) => {
    const r = await findUserSecretsId(memoryFs({ [CSPROJ]: `<Project>${element}</Project>`, '/repo/Directory.Build.props': msbuild('shared') }), CSPROJ);
    expect(r).toEqual({ diagnostics: [], watchPaths: [] });
  });

  /** Validates that a commented-out element is not an id. Expected: the lookup goes on to the props file. */
  it('ignores a commented-out element', async () => {
    const r = await findUserSecretsId(memoryFs({ [CSPROJ]: `<Project><!-- ${msbuild('old')} --></Project>`, '/repo/Directory.Build.props': msbuild('shared') }), CSPROJ);
    expect(r.id).toBe('shared');
  });

  /** Validates expansion of the project name, in any case, so projects sharing a props file get their own ids. */
  it('expands $(MSBuildProjectName)', async () => {
    const r = await findUserSecretsId(memoryFs({ [CSPROJ]: '<Project />', '/repo/Directory.Build.props': msbuild('$(msbuildprojectname)-secrets') }), CSPROJ);
    expect(r.id).toBe('Api-secrets');
  });

  /** Validates an id using a property that is not evaluated. Expected: no id (not a wrong path) and an info naming the file. */
  it('reports an id using any other MSBuild property', async () => {
    const r = await findUserSecretsId(memoryFs({ [CSPROJ]: msbuild('$(Company)-x') }), CSPROJ);
    expect(r.id).toBeUndefined();
    expect(r.diagnostics).toEqual([{ severity: 'info', message: expect.stringContaining('Api.csproj') }]);
  });

  /** Validates that a folder above the project that cannot be read does not fail the panel. Expected: skipped, as MSBuild skips it. */
  it('skips a Directory.Build.props it may not read', async () => {
    const inner = memoryFs({ [CSPROJ]: '<Project />', '/repo/Directory.Build.props': msbuild('shared') });
    const denied = {
      ...inner,
      readFile: async (p: string): Promise<string | undefined> => {
        if (slashes([p])[0] === '/repo/src/Directory.Build.props') throw Object.assign(new Error('denied'), { code: 'EACCES' });
        return inner.readFile(p);
      },
    };
    expect((await findUserSecretsId(denied, CSPROJ)).id).toBe('shared');
  });

  /** Validates a project with no id anywhere. Expected: no id, no message, and the walk ends at the root. */
  it('finds nothing without an id', async () => {
    const r = await findUserSecretsId(memoryFs({ [CSPROJ]: '<Project />' }), CSPROJ);
    expect(r.id).toBeUndefined();
    expect(r.diagnostics).toEqual([]);
  });
});
