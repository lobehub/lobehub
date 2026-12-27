import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildCliOta, canonicalJson, CHANNELS, minNodeOf } from '../buildCliOta.mjs';
import { canonicalJson as desktopCanonicalJson } from '../buildRendererManifest.mjs';

let root;
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const privateKeyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'cli-ota-build-'));
  mkdirSync(path.join(root, 'cli', 'dist'), { recursive: true });
  writeFileSync(path.join(root, 'cli', 'dist', 'index.js'), 'console.log("lh")');
  writeFileSync(
    path.join(root, 'cli', 'package.json'),
    JSON.stringify({ engines: { node: '>=22.15' }, name: '@lobehub/cli', version: '0.0.500' }),
  );
});

afterEach(() => rmSync(root, { force: true, recursive: true }));

const build = (overrides = {}) =>
  buildCliOta({
    channels: ['stable', 'canary'],
    cliDir: path.join(root, 'cli'),
    objectsBaseUrl: 'https://updates.test/cli/objects/',
    out: path.join(root, 'out'),
    privateKeyPem,
    ...overrides,
  });

describe('buildCliOta', () => {
  it('writes shared objects and a signed manifest per channel', () => {
    const { version } = build();
    expect(version).toBe('0.0.500');
    for (const channel of ['stable', 'canary']) {
      const manifest = JSON.parse(
        readFileSync(path.join(root, 'out', channel, 'cli', 'host-1', 'latest.json'), 'utf8'),
      );
      expect(manifest).toMatchObject({
        channel,
        minHostApi: 1,
        minNode: '22.15.0',
        objectsBaseUrl: 'https://updates.test/cli/objects',
        schemaVersion: 1,
        version: '0.0.500',
      });
      const { signature, ...unsigned } = manifest;
      expect(
        verify(
          null,
          Buffer.from(canonicalJson(unsigned)),
          publicKey,
          Buffer.from(signature, 'base64'),
        ),
      ).toBe(true);
      for (const file of manifest.tree) {
        const content = zstdDecompressSync(
          readFileSync(path.join(root, 'out', 'cli', 'objects', `${file.sha256}.zst`)),
        );
        expect(content.length).toBe(file.size);
      }
    }
    const pkgFile = JSON.parse(
      readFileSync(path.join(root, 'out', 'stable', 'cli', 'host-1', 'latest.json')),
    ).tree.find((file) => file.path === 'package.json');
    expect(
      JSON.parse(
        zstdDecompressSync(
          readFileSync(path.join(root, 'out', 'cli', 'objects', `${pkgFile.sha256}.zst`)),
        ),
      ),
    ).toEqual({ name: '@lobehub/cli', type: 'module', version: '0.0.500' });
  });

  it('writes a feed for every host API the release runs on', () => {
    const hosts = (name, options) => {
      const out = path.join(root, name);
      build({ out, ...options });
      return readdirSync(path.join(out, 'stable', 'cli')).filter((dir) => dir.startsWith('host-'));
    };
    expect(hosts('both', { hostApi: 2, minHostApi: 1 })).toEqual(['host-1', 'host-2']);
    expect(hosts('new', { hostApi: 2, minHostApi: 2 })).toEqual(['host-2']);
    expect(() => build({ hostApi: 1, minHostApi: 2 })).toThrow(/minHostApi/);
  });

  it('builds the channels that follow the released CLI tag', () => {
    const { manifests } = build({ channels: undefined, tag: 'latest' });
    expect(Object.keys(manifests).sort()).toEqual([...CHANNELS].sort());
    expect(() => build({ channels: undefined, tag: 'next' })).toThrow(/tag "next"/);
  });

  it('signs the same canonical form the desktop verifies', () => {
    const value = { b: [1, { d: 'x', c: null }], a: true };
    expect(canonicalJson(value)).toBe(desktopCanonicalJson(value));
  });

  it('refuses to build without a key, an https base or known channels', () => {
    expect(() => build({ privateKeyPem: '' })).toThrow(/signing key/);
    expect(() => build({ objectsBaseUrl: 'http://x' })).toThrow(/https/);
    expect(() => build({ channels: ['prod'] })).toThrow(/channels/);
  });

  it('reads the node floor from engines.node', () => {
    expect(minNodeOf('>=22.15')).toBe('22.15.0');
    expect(minNodeOf('>= 24')).toBe('24.0.0');
    expect(() => minNodeOf('^22')).toThrow();
  });
});
