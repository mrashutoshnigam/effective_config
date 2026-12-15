import * as path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DOTNET_ECOSYSTEM } from '../../src/dotnet/ecosystem';
import { RAILS_ECOSYSTEM } from '../../src/rails/ecosystem';

/** Workspace folder of the fake host. */
const ROOT = path.resolve('/ws');

/** What the fake `vscode` returns: the setting, the files found, and the exclude glob it was last given. */
const host = vi.hoisted(() => ({ ignored: [] as string[], files: [] as string[], exclude: undefined as string | undefined }));

vi.mock('vscode', () => ({
  Uri: { file: (fsPath: string) => ({ fsPath }) },
  workspace: {
    get workspaceFolders() {
      return [{ uri: { fsPath: ROOT } }];
    },
    getConfiguration: () => ({ get: (key: string) => (key === 'discovery.ignoredFolders' ? host.ignored : undefined) }),
    findFiles: async (_glob: string, exclude?: string) => {
      host.exclude = exclude;
      return host.files.map((fsPath) => ({ fsPath }));
    },
    fs: { readDirectory: async () => [['appsettings.json', 1]] },
  },
}));

describe('discovery with a custom ignore list', () => {
  beforeEach(() => {
    host.exclude = undefined;
  });

  /**
   * `findFiles` matches excludes case-sensitively on Linux, so the .NET discovery checks the names again. Expected: the
   * project under `Legacy` is dropped although the fake `findFiles` returned it.
   */
  it('.NET ignores folder names case-insensitively', async () => {
    host.ignored = ['legacy'];
    host.files = [path.join(ROOT, 'Legacy', 'Old', 'Old.csproj'), path.join(ROOT, 'Api', 'Api.csproj')];
    expect((await DOTNET_ECOSYSTEM.discover([])).map((p) => p.name)).toEqual(['Api']);
  });

  /**
   * The Rails marker lies in `config`, so excluding that folder from the search would hide every Rails application.
   * Expected: `config` is not excluded and the application is found, while one inside a `config` folder is ignored.
   */
  it('Rails applications survive ignoring config', async () => {
    host.ignored = ['config', 'tmp'];
    host.files = [path.join(ROOT, 'shop', 'config', 'application.rb'), path.join(ROOT, 'config', 'inner', 'config', 'application.rb')];
    expect((await RAILS_ECOSYSTEM.discover([])).map((p) => p.name)).toEqual(['shop']);
    expect(host.exclude).toBe('**/{tmp}/**');
  });
});
