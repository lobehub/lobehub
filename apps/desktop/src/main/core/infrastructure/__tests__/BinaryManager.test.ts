import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { App as AppCore } from '../../App';
import type { BinarySpec, BinaryStatus } from '../BinaryManager';

const { mockUserDataDir, setUserDataDir } = vi.hoisted(() => {
  const ref = { current: '' };
  return {
    mockUserDataDir: ref,
    setUserDataDir: (dir: string) => {
      ref.current = dir;
    },
  };
});

const { invalidateSpy, platformSpy } = vi.hoisted(() => ({
  invalidateSpy: vi.fn(),
  platformSpy: vi.fn<() => NodeJS.Platform>(),
}));

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  platform: platformSpy,
}));

vi.mock('@lobechat/heterogeneous-agents/resolveCliCommand', () => ({
  invalidateLoginShellPathCache: invalidateSpy,
}));

vi.mock('electron', () => ({
  app: {
    getPath: (key: string) => {
      if (key === 'userData') return mockUserDataDir.current;
      throw new Error(`unexpected app.getPath('${key}') in test`);
    },
  },
}));

// Import AFTER the mocks so the singleton logger and electron stub are wired.
const { BinaryManager, defineCommandBinary } = await import('../BinaryManager');

const stubApp = {} as AppCore;

const writeInstalledMarker = async (
  cacheRoot: string,
  name: string,
  version: string,
  fileContent = 'fake-binary',
) => {
  const dir = path.join(cacheRoot, name, version);
  await mkdir(dir, { recursive: true });
  const fileName = process.platform === 'win32' ? `${name}.exe` : name;
  await writeFile(path.join(dir, fileName), fileContent, 'utf8');
  await writeFile(path.join(cacheRoot, name, '.installed'), version, 'utf8');
  return path.join(dir, fileName);
};

let workspace: string;
let cacheRoot: string;
let originalPath: string | undefined;

beforeEach(async () => {
  workspace = await mkdtemp(path.join(tmpdir(), 'binmgr-'));
  cacheRoot = path.join(workspace, 'bin');
  setUserDataDir(workspace);
  originalPath = process.env.PATH;
  platformSpy.mockReturnValue(process.platform);
});

afterEach(async () => {
  process.env.PATH = originalPath;
  await rm(workspace, { force: true, recursive: true });
});

describe('BinaryManager', () => {
  describe('register / getRegistered / isRegistered', () => {
    it('records specs and categories, surfaces manageable flag', () => {
      const mgr = new BinaryManager(stubApp);
      const a: BinarySpec = {
        detect: async () => ({ available: false }),
        name: 'a',
      };
      const b: BinarySpec = {
        detect: async () => ({ available: false }),
        manage: { pinnedVersion: '1.0.0', release: () => 'https://example.com/b' },
        name: 'b',
      };
      mgr.register(a, 'content-search');
      mgr.register(b, 'browser-automation');

      expect(mgr.getRegistered()).toEqual(['a', 'b']);
      expect(mgr.isRegistered('a')).toBe(true);
      expect(mgr.isRegistered('missing')).toBe(false);
      expect(mgr.getCategories()).toEqual(['content-search', 'browser-automation']);
      expect(mgr.getInCategory('browser-automation').map((s) => s.name)).toEqual(['b']);
    });
  });

  describe('login-shell PATH freshness', () => {
    const spec: BinarySpec = {
      detect: async () => ({ available: false }),
      name: 'probe-target',
    };

    beforeEach(() => invalidateSpy.mockClear());

    it('re-reads the login-shell PATH on a forced detect', () => {
      // Rescan means "I just installed something" — the PATH cached for this
      // process may predate the edit. Hooked on `detect` because that is the
      // one method the sweeping variants route through; wiring the callers
      // individually is how the first version missed the path that mattered.
      const mgr = new BinaryManager(stubApp);
      mgr.register(spec, 'content-search');

      return mgr.detect('probe-target', true).then(() => {
        expect(invalidateSpy).toHaveBeenCalled();
      });
    });

    it('leaves the cache alone on an ordinary detect', () => {
      const mgr = new BinaryManager(stubApp);
      mgr.register(spec, 'content-search');

      return mgr.detect('probe-target').then(() => {
        expect(invalidateSpy).not.toHaveBeenCalled();
      });
    });

    it('drops it once for a forced sweep, not once per registered binary', async () => {
      const mgr = new BinaryManager(stubApp);
      mgr.register({ ...spec, name: 'one' }, 'content-search');
      mgr.register({ ...spec, name: 'two' }, 'content-search');

      await mgr.detectAll(true);

      // `detectAll` drops it up front and each `detect` would drop it again;
      // what matters is that the sweep cannot be satisfied by a pre-Rescan
      // value, not the exact count — so assert it happened, and that a
      // non-forced sweep never touches it.
      expect(invalidateSpy).toHaveBeenCalled();

      invalidateSpy.mockClear();
      await mgr.detectAll();
      expect(invalidateSpy).not.toHaveBeenCalled();
    });

    it('leaves the refresh to the scan when a forced detect opts out of it', async () => {
      const mgr = new BinaryManager(stubApp);
      mgr.register(spec, 'content-search');

      await mgr.detect('probe-target', true, { refreshEnvironment: false });
      expect(invalidateSpy).not.toHaveBeenCalled();
    });
  });

  describe('running-distros-only lookups', () => {
    beforeEach(() => platformSpy.mockReturnValue('win32'));

    it.each(['darwin', 'linux'] as const)(
      'replaces a stale positive with a full miss on %s, even with WSL scope supplied',
      async (platform) => {
        platformSpy.mockReturnValue(platform);
        const detect = vi
          .fn<() => Promise<BinaryStatus>>()
          .mockResolvedValueOnce({ available: true, path: '/usr/bin/codex' })
          .mockResolvedValueOnce({ available: false });
        const mgr = new BinaryManager(stubApp);
        mgr.register({ detect, name: 'codex' }, 'cli-agents');

        await mgr.detect('codex', true);
        expect(mgr.getStatus('codex')?.available).toBe(true);
        await mgr.detect('codex', true, { wslScope: 'running' });
        expect(mgr.getStatus('codex')?.available).toBe(false);
        expect(await mgr.detect('codex')).toMatchObject({ available: false });
        expect(detect).toHaveBeenCalledTimes(2);
      },
    );

    it('does not record a miss that a full WSL lookup might not have', async () => {
      const detect = vi.fn(async () => ({ available: false }) as BinaryStatus);
      const mgr = new BinaryManager(stubApp);
      mgr.register({ detect, name: 'codex' }, 'cli-agents');

      await mgr.detect('codex', true, { wslScope: 'running' });

      // Launch preflight reads the cache; it must run its own full detection.
      expect(mgr.getStatus('codex')).toBeUndefined();
      expect(detect).toHaveBeenCalledWith({ wslScope: 'running' });
    });

    it('clears a prior negative cache entry so launch can check again', async () => {
      const detect = vi.fn(async () => ({ available: false }) as BinaryStatus);
      const mgr = new BinaryManager(stubApp);
      mgr.register({ detect, name: 'codex' }, 'cli-agents');

      await mgr.detect('codex', true);
      expect(mgr.getStatus('codex')?.available).toBe(false);
      await mgr.detect('codex', true, { wslScope: 'running' });
      expect(mgr.getStatus('codex')).toBeUndefined();
    });

    it('records what it found', async () => {
      const found: BinaryStatus = { available: true, path: '/usr/bin/codex' };
      const mgr = new BinaryManager(stubApp);
      mgr.register({ detect: async () => found, name: 'codex' }, 'cli-agents');

      await mgr.detect('codex', true, { wslScope: 'running' });

      expect(mgr.getStatus('codex')).toMatchObject(found);
    });
  });

  describe('detect', () => {
    it('caches detect() and stamps `source: system` for PATH-resolved binaries', async () => {
      const mgr = new BinaryManager(stubApp);
      const detect = vi.fn<() => Promise<BinaryStatus>>().mockResolvedValue({
        available: true,
        path: '/usr/local/bin/foo',
        version: '1.0',
      });
      mgr.register({ detect, name: 'foo' }, 'content-search');

      const first = await mgr.detect('foo');
      const second = await mgr.detect('foo');

      expect(first.source).toBe('system');
      expect(first.manageable).toBe(false);
      expect(detect).toHaveBeenCalledTimes(1);
      expect(second).toBe(first);
    });

    it('prefers the managed cache over the spec detect() result', async () => {
      const installedPath = await writeInstalledMarker(cacheRoot, 'foo', '2.3.4');
      const mgr = new BinaryManager(stubApp);
      const detect = vi.fn<() => Promise<BinaryStatus>>().mockResolvedValue({
        available: true,
        path: '/usr/local/bin/foo',
        version: '1.0.0',
      });
      mgr.register(
        {
          detect,
          manage: { pinnedVersion: '2.3.4', release: () => 'https://example.com/foo' },
          name: 'foo',
        },
        'browser-automation',
      );

      const status = await mgr.detect('foo');

      expect(status.available).toBe(true);
      expect(status.source).toBe('managed');
      expect(status.path).toBe(installedPath);
      expect(status.version).toBe('2.3.4');
      expect(status.manageable).toBe(true);
      // Managed cache shortcut means we never bothered the spec's detect().
      expect(detect).not.toHaveBeenCalled();
    });

    it('re-probes an unavailable binary once the cached verdict ages out', async () => {
      // A negative is often transient — the CLI printed an upgrade banner that
      // failed validation, or it simply wasn't installed yet. Caching it for
      // the whole session pins the UI to "not installed" with no way back.
      vi.useFakeTimers();

      try {
        const mgr = new BinaryManager(stubApp);
        const detect = vi
          .fn<() => Promise<BinaryStatus>>()
          .mockResolvedValueOnce({ available: false })
          .mockResolvedValue({ available: true, path: '/usr/local/bin/foo', version: '1.0' });
        mgr.register({ detect, name: 'foo' }, 'content-search');

        expect((await mgr.detect('foo')).available).toBe(false);
        // Repeated scans within the window reuse the verdict.
        expect((await mgr.detect('foo')).available).toBe(false);
        expect(detect).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(60_001);
        const recovered = await mgr.detect('foo');

        expect(recovered.available).toBe(true);
        expect(detect).toHaveBeenCalledTimes(2);

        // A positive verdict stays cached for the session.
        vi.advanceTimersByTime(60_001);
        await mgr.detect('foo');
        expect(detect).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('marks unavailable + manageable when neither managed cache nor PATH has the binary', async () => {
      const mgr = new BinaryManager(stubApp);
      mgr.register(
        {
          detect: async () => ({ available: false }),
          manage: { pinnedVersion: '1.0.0', release: () => 'https://example.com/foo' },
          name: 'foo',
        },
        'browser-automation',
      );

      const status = await mgr.detect('foo');

      expect(status.available).toBe(false);
      expect(status.manageable).toBe(true);
      expect(status.source).toBeUndefined();
    });
  });

  describe('findManagedPath / readInstalledVersion', () => {
    it('reads back the latest installed marker', async () => {
      const expected = await writeInstalledMarker(cacheRoot, 'foo', '9.9.9');
      const mgr = new BinaryManager(stubApp);
      mgr.register({ detect: async () => ({ available: false }), name: 'foo' });

      await expect(mgr.findManagedPath('foo')).resolves.toBe(expected);
      await expect(mgr.readInstalledVersion('foo')).resolves.toBe('9.9.9');
    });

    it('returns null when the marker points at a missing file', async () => {
      const dir = path.join(cacheRoot, 'foo', '1.0.0');
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(cacheRoot, 'foo', '.installed'), '1.0.0', 'utf8');
      // intentionally do NOT create the executable file

      const mgr = new BinaryManager(stubApp);
      mgr.register({ detect: async () => ({ available: false }), name: 'foo' });

      await expect(mgr.findManagedPath('foo')).resolves.toBeNull();
    });

    it('returns null when no install marker exists', async () => {
      const mgr = new BinaryManager(stubApp);
      mgr.register({ detect: async () => ({ available: false }), name: 'foo' });

      await expect(mgr.findManagedPath('foo')).resolves.toBeNull();
      await expect(mgr.readInstalledVersion('foo')).resolves.toBeNull();
    });
  });

  describe('augmentPath', () => {
    it('appends each installed managed dir to PATH, idempotent across runs', async () => {
      const installed = await writeInstalledMarker(cacheRoot, 'foo', '1.2.3');
      const mgr = new BinaryManager(stubApp);
      mgr.register({ detect: async () => ({ available: false }), name: 'foo' });
      mgr.register({ detect: async () => ({ available: false }), name: 'bar' }); // no install

      const before = process.env.PATH ?? '';
      await mgr.augmentPath();

      const sep = process.platform === 'win32' ? ';' : ':';
      const installDir = path.dirname(installed);
      expect((process.env.PATH ?? '').split(sep)).toContain(installDir);

      // Second call must not duplicate the entry.
      await mgr.augmentPath();
      const segments = (process.env.PATH ?? '').split(sep);
      expect(segments.filter((s) => s === installDir)).toHaveLength(1);
      expect(process.env.PATH).toContain(before);
    });
  });

  describe('ensure', () => {
    it('returns the managed path when one is already installed', async () => {
      const installed = await writeInstalledMarker(cacheRoot, 'foo', '0.1.0');
      const mgr = new BinaryManager(stubApp);
      mgr.register(
        {
          detect: async () => ({ available: false }),
          manage: { pinnedVersion: '0.1.0', release: () => 'https://example.com/foo' },
          name: 'foo',
        },
        'browser-automation',
      );

      await expect(mgr.ensure('foo')).resolves.toBe(installed);
    });

    it('returns the system PATH path when no managed copy exists', async () => {
      const mgr = new BinaryManager(stubApp);
      mgr.register(
        {
          detect: async () => ({ available: true, path: '/usr/bin/foo', version: '1.0' }),
          manage: { pinnedVersion: '2.0.0', release: () => 'https://example.com/foo' },
          name: 'foo',
        },
        'browser-automation',
      );

      await expect(mgr.ensure('foo')).resolves.toBe('/usr/bin/foo');
    });

    it('throws when the binary is unavailable AND has no manage spec', async () => {
      const mgr = new BinaryManager(stubApp);
      mgr.register(
        {
          detect: async () => ({ available: false }),
          name: 'foo',
        },
        'content-search',
      );

      await expect(mgr.ensure('foo')).rejects.toThrow(
        /not available on the system PATH and does not opt into management/i,
      );
    });

    it('de-dupes concurrent ensure() calls into a single install', async () => {
      const mgr = new BinaryManager(stubApp);
      const install = vi
        .spyOn(mgr, 'install')
        .mockImplementation(async (name: string) => `/managed/${name}`);

      mgr.register(
        {
          detect: async () => ({ available: false }),
          manage: { pinnedVersion: '1.0.0', release: () => 'https://example.com/foo' },
          name: 'foo',
        },
        'browser-automation',
      );

      const [a, b, c] = await Promise.all([
        mgr.ensure('foo'),
        mgr.ensure('foo'),
        mgr.ensure('foo'),
      ]);

      expect(a).toBe('/managed/foo');
      expect(b).toBe(a);
      expect(c).toBe(a);
      expect(install).toHaveBeenCalledTimes(1);
    });
  });

  describe('install', () => {
    it('throws for unmanageable binaries', async () => {
      const mgr = new BinaryManager(stubApp);
      mgr.register({ detect: async () => ({ available: false }), name: 'foo' });
      await expect(mgr.install('foo')).rejects.toThrow(/not manageable/i);
    });
  });

  describe('upgrade', () => {
    it('no-ops when the requested version matches the installed marker', async () => {
      const installed = await writeInstalledMarker(cacheRoot, 'foo', '5.5.5');
      const mgr = new BinaryManager(stubApp);
      const installSpy = vi.spyOn(mgr, 'install');
      mgr.register(
        {
          detect: async () => ({ available: false }),
          manage: { pinnedVersion: '5.5.5', release: () => 'https://example.com/foo' },
          name: 'foo',
        },
        'browser-automation',
      );

      await expect(mgr.upgrade('foo', '5.5.5')).resolves.toBe(installed);
      expect(installSpy).not.toHaveBeenCalled();
    });
  });
});

describe('defineCommandBinary', () => {
  it('passes manage spec through unchanged', () => {
    const manage = {
      pinnedVersion: '1.0.0',
      release: () => 'https://example.com',
    };
    const spec = defineCommandBinary('demo', { description: 'demo', manage, priority: 7 });
    expect(spec.name).toBe('demo');
    expect(spec.description).toBe('demo');
    expect(spec.priority).toBe(7);
    expect(spec.manage).toBe(manage);
  });
});
