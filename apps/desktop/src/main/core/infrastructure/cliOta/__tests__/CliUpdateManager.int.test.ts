import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { canonicalJson, sha256File } from '../../coreOta/manifest';
import { readPointer, writePointer } from '../../ota/pointer';
import { CLI_HOST_API, type CliManifest } from '../manifest';

const { electronMock, loggerMock } = vi.hoisted(() => ({
  electronMock: {
    app: { getPath: vi.fn() },
    net: { fetch: vi.fn(), isOnline: vi.fn(() => true) },
  },
  loggerMock: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock('@/utils/logger', () => ({ createLogger: () => loggerMock }));
vi.mock('electron', () => electronMock);
vi.mock('@/modules/updater/configs', () => ({
  BUILD_CHANNEL: 'stable',
  UPDATE_CHANNEL: 'stable',
  UPDATE_SERVER_URL: 'https://updates.test/stable',
  coerceStoredUpdateChannel: (channel?: string) => (channel === 'canary' ? 'canary' : 'stable'),
}));
vi.mock('@/modules/cliEmbedding', () => ({
  CLI_POINTER_ABI: 'cli-host-api-1',
  getCliOtaRoot: () => {
    throw new Error('tests pass otaRoot');
  },
  resolveBuiltinCliScript: () => {
    throw new Error('tests pass builtinScript');
  },
}));

const ABI = 'cli-host-api-1';
const SERVER = 'https://updates.test';
const OBJECTS = 'https://cdn.test/cli/objects';
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const PUBLIC_KEY_PEM = publicKey.export({ format: 'pem', type: 'spki' }).toString();

let userData: string;
let builtinDir: string;
let served: Map<string, Buffer>;
const otaRoot = () => path.join(userData, 'ota', 'cli');

const fetchImpl = vi.fn(async (url: string) =>
  served.has(url)
    ? new Response(new Uint8Array(served.get(url)!))
    : new Response('nope', { status: 404 }),
);

const release = (
  version: string,
  overrides: Partial<Omit<CliManifest, 'signature'>> = {},
  channel: CliManifest['channel'] = 'stable',
): CliManifest => {
  const files = {
    'dist/index.js': `console.log(${JSON.stringify(version)});`,
    'package.json': JSON.stringify({ name: '@lobehub/cli', type: 'module', version }),
  };
  const tree = Object.entries(files).map(([p, content]) => {
    const buffer = Buffer.from(content);
    served.set(`${OBJECTS}/${sha256File(buffer)}.zst`, zstdCompressSync(buffer));
    return { path: p, sha256: sha256File(buffer), size: buffer.length };
  });
  const unsigned = {
    channel,
    minHostApi: 1,
    minNode: '22.15.0',
    objectsBaseUrl: OBJECTS,
    rollout: 1,
    schemaVersion: 1 as const,
    tree,
    version,
    ...overrides,
  };
  return {
    ...unsigned,
    signature: sign(null, Buffer.from(canonicalJson(unsigned)), privateKey).toString('base64'),
  };
};

const serve = (manifest: CliManifest, channel = manifest.channel, hostApi = 1) =>
  served.set(
    `${SERVER}/${channel}/cli/host-${hostApi}/latest.json`,
    Buffer.from(JSON.stringify(manifest)),
  );

const loadManager = async (
  options: { channel?: string; hostApi?: number; node?: string; shell?: object | null } = {},
) => {
  vi.resetModules();
  const { CliUpdateManager } = await import('../CliUpdateManager');
  const app = { storeManager: { get: vi.fn(() => options.channel ?? 'stable') } };
  const manager = new CliUpdateManager(app as never, {
    builtinScript: path.join(builtinDir, 'dist', 'index.js'),
    compatibility: { hostApi: options.hostApi ?? 1, node: options.node ?? '22.20.0' },
    fetchImpl,
    otaRoot: otaRoot(),
    shell:
      options.shell === null
        ? undefined
        : ({ publicKey: PUBLIC_KEY_PEM, ...options.shell } as never),
  });
  await manager.initialize();
  return manager;
};

const pointer = () => readPointer(otaRoot(), ABI);

beforeEach(() => {
  vi.clearAllMocks();
  served = new Map();
  userData = mkdtempSync(path.join(tmpdir(), 'cli-ota-user-'));
  builtinDir = mkdtempSync(path.join(tmpdir(), 'cli-ota-builtin-'));
  mkdirSync(path.join(builtinDir, 'dist'), { recursive: true });
  writeFileSync(path.join(builtinDir, 'dist', 'index.js'), 'console.log("builtin")');
  writeFileSync(path.join(builtinDir, 'package.json'), JSON.stringify({ version: '1.0.0' }));
  electronMock.app.getPath.mockReturnValue(userData);
});

afterEach(() => {
  rmSync(userData, { force: true, recursive: true });
  rmSync(builtinDir, { force: true, recursive: true });
});

describe('CliUpdateManager', () => {
  it('installs a newer CLI and points new calls at it', async () => {
    serve(release('1.1.0'));
    const manager = await loadManager();
    expect(await manager.checkForUpdates()).toBe('updated');
    expect(pointer()).toMatchObject({ current: '1.1.0', previous: null });
    expect(
      readFileSync(path.join(otaRoot(), 'versions', '1.1.0', 'dist', 'index.js'), 'utf8'),
    ).toContain('1.1.0');
    expect(JSON.parse(readFileSync(path.join(otaRoot(), 'last-check.json'), 'utf8'))).toMatchObject(
      { active: '1.1.0', outcome: 'updated', remoteVersion: '1.1.0' },
    );

    serve(release('1.2.0'));
    expect(await manager.checkForUpdates()).toBe('updated');
    expect(pointer()).toMatchObject({ current: '1.2.0', previous: '1.1.0' });
  });

  it('stays enabled on macOS stable, where core OTA is off', async () => {
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    try {
      serve(release('1.1.0'));
      const manager = await loadManager();
      expect(manager.enabled).toBe(true);
      expect(await manager.checkForUpdates()).toBe('updated');
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
    }
  });

  it('does not move to a version that is not newer than the active one', async () => {
    serve(release('1.0.0'));
    const manager = await loadManager();
    expect(await manager.checkForUpdates()).toBe('up-to-date');
    expect(pointer().current).toBeNull();
  });

  it('skips a CLI the host cannot run', async () => {
    serve(release('1.1.0', { minHostApi: 2 }));
    const manager = await loadManager();
    expect(await manager.checkForUpdates()).toBe('incompatible-host-api');
    serve(release('1.1.0', { minNode: '24.0.0' }));
    expect(await manager.checkForUpdates()).toBe('incompatible-node');
    expect(pointer().current).toBeNull();
  });

  it('keeps updating an older host after a CLI that needs a newer one ships', async () => {
    serve(release('1.1.0'));
    serve(release('1.2.0', { minHostApi: 2 }), 'stable', 2);
    await (await loadManager()).checkForUpdates();
    expect(pointer().current).toBe('1.1.0');
    await (await loadManager({ hostApi: 2 })).checkForUpdates();
    expect(pointer().current).toBe('1.2.0');
  });

  it('rejects a manifest with a bad signature or for another channel', async () => {
    serve({ ...release('1.1.0'), version: '9.9.9' });
    const manager = await loadManager();
    expect(await manager.checkForUpdates()).toBe('failed');
    expect(manager.getStatus().lastError).toBe('Manifest signature invalid');
    serve(release('1.1.0', {}, 'canary'), 'stable');
    expect(await manager.checkForUpdates()).toBe('failed');
    expect(manager.getStatus().lastError).toBe('Manifest channel mismatch');
    expect(pointer().current).toBeNull();
  });

  it('rejects an object whose content does not match the manifest', async () => {
    const manifest = release('1.1.0');
    served.set(`${OBJECTS}/${manifest.tree[0].sha256}.zst`, zstdCompressSync(Buffer.from('evil')));
    serve(manifest);
    const manager = await loadManager();
    expect(await manager.checkForUpdates()).toBe('failed');
    expect(pointer().current).toBeNull();
    expect(existsSync(path.join(otaRoot(), 'versions', '1.1.0'))).toBe(false);
  });

  it('falls back to the bundled CLI once an app update ships a newer one', async () => {
    serve(release('1.1.0'));
    await (await loadManager()).checkForUpdates();
    writeFileSync(path.join(builtinDir, 'package.json'), JSON.stringify({ version: '1.2.0' }));
    const manager = await loadManager();
    expect(pointer()).toMatchObject({ current: null, previous: null });
    expect(manager.activeVersion).toBe('1.2.0');
  });

  it('blacklists a version the entry could not load and rolls back to the previous one', async () => {
    serve(release('1.1.0'));
    const manager = await loadManager();
    await manager.checkForUpdates();
    serve(release('1.2.0'));
    await manager.checkForUpdates();
    mkdirSync(path.join(otaRoot(), 'failed'), { recursive: true });
    writeFileSync(path.join(otaRoot(), 'failed', '1.2.0'), 'SyntaxError');

    await loadManager();
    expect(pointer()).toMatchObject({ blacklist: ['1.2.0'], current: '1.1.0', previous: null });
    expect(existsSync(path.join(otaRoot(), 'failed'))).toBe(false);
  });

  it('ignores a pointer written for another host API', async () => {
    writePointer(otaRoot(), {
      abi: 'cli-host-api-0',
      blacklist: [],
      channel: 'stable',
      current: '1.1.0',
      previous: null,
      staged: null,
    });
    const manager = await loadManager();
    expect(manager.activeVersion).toBe('1.0.0');
  });

  it('keeps only the current and previous versions', async () => {
    const manager = await loadManager();
    for (const version of ['1.1.0', '1.2.0', '1.3.0']) {
      serve(release(version));
      await manager.checkForUpdates();
    }
    await (manager as unknown as { gcTask: Promise<void> }).gcTask;
    expect(existsSync(path.join(otaRoot(), 'versions', '1.1.0'))).toBe(false);
    expect(existsSync(path.join(otaRoot(), 'versions', '1.2.0'))).toBe(true);
    expect(existsSync(path.join(otaRoot(), 'versions', '1.3.0'))).toBe(true);
  });

  it('accepts a release built by the CLI release job', async () => {
    const script = new URL('../../../../../../scripts/buildCliOta.mjs', import.meta.url).href;
    const { buildCliOta, HOST_API } = await import(/* @vite-ignore */ script);
    // The release job cannot import the desktop's constant; a mismatch would skip a host's feed.
    expect(HOST_API).toBe(CLI_HOST_API);
    const cliDir = path.join(userData, 'release-cli');
    mkdirSync(path.join(cliDir, 'dist'), { recursive: true });
    writeFileSync(path.join(cliDir, 'dist', 'index.js'), 'console.log("released")');
    writeFileSync(
      path.join(cliDir, 'package.json'),
      JSON.stringify({ engines: { node: '>=22.15' }, name: '@lobehub/cli', version: '1.4.0' }),
    );
    const out = path.join(userData, 'release-out');
    buildCliOta({
      channels: ['stable'],
      cliDir,
      objectsBaseUrl: OBJECTS,
      out,
      privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    });
    served.set(
      `${SERVER}/stable/cli/host-1/latest.json`,
      readFileSync(path.join(out, 'stable', 'cli', 'host-1', 'latest.json')),
    );
    for (const name of ['dist/index.js', 'package.json']) {
      const manifest = JSON.parse(
        readFileSync(path.join(out, 'stable', 'cli', 'host-1', 'latest.json'), 'utf8'),
      );
      const file = manifest.tree.find((entry: { path: string }) => entry.path === name);
      served.set(
        `${OBJECTS}/${file.sha256}.zst`,
        readFileSync(path.join(out, 'cli', 'objects', `${file.sha256}.zst`)),
      );
    }
    const manager = await loadManager();
    expect(await manager.checkForUpdates()).toBe('updated');
    expect(
      JSON.parse(readFileSync(path.join(otaRoot(), 'versions', '1.4.0', 'package.json'), 'utf8')),
    ).toEqual({ name: '@lobehub/cli', type: 'module', version: '1.4.0' });
  });

  describe('scheduled checks', () => {
    const HOUR = 60 * 60 * 1000;
    const managers: { stop: () => void }[] = [];

    /** Launch the app and let its first scheduled check run. */
    const launch = async (channel?: string) => {
      const manager = await loadManager({ channel });
      managers.push(manager);
      manager.startScheduledChecks();
      const pass = async (ms: number) => {
        vi.advanceTimersByTime(ms);
        await (manager as unknown as { checkTask: Promise<unknown> }).checkTask;
      };
      await pass(30_000);
      return pass;
    };

    beforeEach(() => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
    });

    afterEach(() => {
      for (const manager of managers.splice(0)) manager.stop();
      vi.useRealTimers();
    });

    it('takes at most one update a day on stable, across restarts', async () => {
      serve(release('1.1.0'));
      const pass = await launch();
      expect(pointer().current).toBe('1.1.0');

      serve(release('1.2.0'));
      await pass(5 * HOUR);
      expect(pointer().current).toBe('1.1.0');

      const passAfterRestart = await launch();
      expect(pointer().current).toBe('1.1.0');
      await passAfterRestart(19 * HOUR);
      expect(pointer().current).toBe('1.2.0');
    });

    it('keeps checking every hour on the other channels', async () => {
      serve(release('1.1.0', {}, 'canary'));
      const pass = await launch('canary');
      serve(release('1.2.0', {}, 'canary'));
      await pass(HOUR);
      expect(pointer().current).toBe('1.2.0');
    });

    it('retries a failed stable check within the hour', async () => {
      serve({ ...release('1.1.0'), version: '9.9.9' });
      const pass = await launch();
      expect(pointer().current).toBeNull();
      serve(release('1.1.0'));
      await pass(HOUR);
      expect(pointer().current).toBe('1.1.0');
    });

    it('does not leave stable on a version that fails to load until the next day', async () => {
      serve(release('1.1.0'));
      const pass = await launch();
      mkdirSync(path.join(otaRoot(), 'failed'), { recursive: true });
      writeFileSync(path.join(otaRoot(), 'failed', '1.1.0'), 'SyntaxError');
      serve(release('1.2.0'));
      await pass(HOUR);
      expect(pointer()).toMatchObject({ blacklist: ['1.1.0'], current: '1.2.0' });
    });

    it.each(['the app keeps running', 'the app is relaunched'])(
      'keeps looking for the fix every hour while there is none, when %s',
      async (when) => {
        serve(release('1.1.0'));
        let pass = await launch();
        mkdirSync(path.join(otaRoot(), 'failed'), { recursive: true });
        writeFileSync(path.join(otaRoot(), 'failed', '1.1.0'), 'SyntaxError');
        if (when === 'the app is relaunched') pass = await launch();
        else await pass(HOUR);
        expect(pointer()).toMatchObject({ blacklist: ['1.1.0'], current: null });

        serve(release('1.2.0'));
        await pass(HOUR);
        expect(pointer().current).toBe('1.2.0');
      },
    );
  });

  it('is disabled without a shell', async () => {
    const manager = await loadManager({ shell: null });
    expect(manager.getStatus().disabledReasons).toContain('missing-shell');
    expect(await manager.checkForUpdates()).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
