import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveCliDirName } from '../constants/identity';
import { log } from '../utils/logger';
import {
  loadActiveWorkspace,
  loadDeviceGatewayUrl,
  loadOrCreateConnectionId,
  loadSettings,
  normalizeUrl,
  resolveDeviceMetricsBacklogPath,
  resolveServerUrl,
  saveActiveWorkspace,
  saveDeviceGatewayUrl,
  saveSettings,
  settingsForLogin,
} from './index';
import { resolveWebUrl } from './webUrl';

const tmpDir = path.join(os.tmpdir(), 'lobehub-cli-test-settings');
// The shared test setup redirects the CLI home via `LOBEHUB_CLI_HOME`, so the
// directory under the stubbed homedir is not the default `.lobehub`.
const settingsDir = path.join(tmpDir, resolveCliDirName());
const settingsFile = path.join(settingsDir, 'settings.json');
const originalServer = process.env.LOBEHUB_SERVER;

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<Record<string, any>>();
  return {
    ...actual,
    default: {
      ...actual.default,
      homedir: () => path.join(os.tmpdir(), 'lobehub-cli-test-settings'),
    },
  };
});

describe('settings', () => {
  beforeEach(() => {
    fs.mkdirSync(tmpDir, { recursive: true });
    delete process.env.LOBEHUB_SERVER;
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { force: true, recursive: true });
    process.env.LOBEHUB_SERVER = originalServer;
    vi.clearAllMocks();
  });

  it('should save and load custom server and gateway settings', () => {
    saveSettings({
      gatewayUrl: 'https://gateway.example.com/',
      serverUrl: 'https://self-hosted.example.com/',
    });

    expect(loadSettings()).toEqual({
      gatewayUrl: 'https://gateway.example.com',
      serverUrl: 'https://self-hosted.example.com',
    });
  });

  describe('device gateway addresses', () => {
    it('binds a saved address to its server only', () => {
      saveDeviceGatewayUrl('https://a.example.com/', 'https://gw-a.example.com/');

      expect(loadDeviceGatewayUrl('https://a.example.com')).toBe('https://gw-a.example.com');
      expect(loadDeviceGatewayUrl('https://b.example.com')).toBeUndefined();
      expect(loadDeviceGatewayUrl('https://app.lobehub.com')).toBeUndefined();
    });

    it('reads a pre-discovery gatewayUrl only for the server it was saved with', () => {
      saveSettings({ gatewayUrl: 'http://localhost:8788', serverUrl: 'https://self.example.com' });
      // LOBEHUB_SERVER points this run at another server than the saved login.
      process.env.LOBEHUB_SERVER = 'https://other.example.com';

      expect(loadDeviceGatewayUrl('https://self.example.com/')).toBe('http://localhost:8788');
      expect(loadDeviceGatewayUrl(resolveServerUrl())).toBeUndefined();
    });

    it('reads a gatewayUrl saved with official cloud as official cloud’s address only', () => {
      saveSettings({ gatewayUrl: 'http://localhost:8788' });

      expect(loadDeviceGatewayUrl('https://app.lobehub.com/')).toBe('http://localhost:8788');
      expect(loadDeviceGatewayUrl('https://self.example.com')).toBeUndefined();
    });

    it('supersedes the legacy value when saving for its server', () => {
      saveSettings({ gatewayUrl: 'http://localhost:8788', serverUrl: 'https://self.example.com' });

      saveDeviceGatewayUrl('https://self.example.com', 'https://gw.self.example.com');

      expect(loadSettings()).toEqual({
        deviceGatewayUrls: { 'https://self.example.com': 'https://gw.self.example.com' },
        serverUrl: 'https://self.example.com',
      });
    });

    it('keeps each address with its own server across logins', () => {
      saveSettings({ gatewayUrl: 'https://gw-a.example.com', serverUrl: 'https://a.example.com' });

      saveSettings(settingsForLogin(loadSettings(), 'https://b.example.com'));

      expect(loadSettings()).toEqual({
        deviceGatewayUrls: { 'https://a.example.com': 'https://gw-a.example.com' },
        serverUrl: 'https://b.example.com',
      });
      expect(loadDeviceGatewayUrl('https://b.example.com')).toBeUndefined();

      saveSettings(settingsForLogin(loadSettings(), 'https://a.example.com'));
      expect(loadDeviceGatewayUrl('https://a.example.com')).toBe('https://gw-a.example.com');
    });

    it('keeps an official cloud gatewayUrl with official cloud across a login elsewhere', () => {
      saveSettings({ gatewayUrl: 'http://localhost:8788' });

      saveSettings(settingsForLogin(loadSettings(), 'https://b.example.com'));

      expect(loadDeviceGatewayUrl('https://b.example.com')).toBeUndefined();
      expect(loadDeviceGatewayUrl('https://app.lobehub.com')).toBe('http://localhost:8788');
    });
  });

  it('should clear official server settings instead of persisting them', () => {
    saveSettings({ serverUrl: 'https://app.lobehub.com/' });

    expect(fs.existsSync(settingsFile)).toBe(false);
    expect(loadSettings()).toBeNull();
  });

  it('should warn when settings file exists but cannot be parsed', () => {
    fs.mkdirSync(settingsDir, { recursive: true });
    fs.writeFileSync(settingsFile, '{invalid json');

    expect(loadSettings()).toBeNull();
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Please delete this file'));
  });

  it('should normalize trailing slashes', () => {
    expect(normalizeUrl('https://self-hosted.example.com/')).toBe(
      'https://self-hosted.example.com',
    );
    expect(normalizeUrl(undefined)).toBeUndefined();
  });

  it('should prefer LOBEHUB_SERVER over settings', () => {
    saveSettings({ serverUrl: 'https://settings.example.com/' });
    process.env.LOBEHUB_SERVER = 'https://env.example.com/';

    expect(resolveServerUrl()).toBe('https://env.example.com');
  });

  it('should fall back to settings then official server', () => {
    saveSettings({ serverUrl: 'https://settings.example.com/' });

    expect(resolveServerUrl()).toBe('https://settings.example.com');

    fs.unlinkSync(settingsFile);

    expect(resolveServerUrl()).toBe('https://api.lobehub.com');
  });

  it('should treat the legacy app.lobehub.com origin as the official API server', () => {
    process.env.LOBEHUB_SERVER = 'https://app.lobehub.com/';
    expect(resolveServerUrl()).toBe('https://api.lobehub.com');

    delete process.env.LOBEHUB_SERVER;
    fs.mkdirSync(settingsDir, { recursive: true });
    fs.writeFileSync(
      settingsFile,
      JSON.stringify({
        deviceGatewayUrls: { 'https://app.lobehub.com': 'http://localhost:8788' },
        serverUrl: 'https://app.lobehub.com',
      }),
    );
    expect(resolveServerUrl()).toBe('https://api.lobehub.com');
    // A gateway saved under the legacy origin still belongs to the official server.
    expect(loadDeviceGatewayUrl('https://api.lobehub.com')).toBe('http://localhost:8788');
  });

  it('should keep a workspace scope saved under the legacy origin on the official server', () => {
    saveActiveWorkspace({
      identity: 'user:u1',
      serverUrl: 'https://app.lobehub.com',
      workspaceId: 'ws_abc123',
    });

    expect(loadActiveWorkspace()?.serverUrl).toBe(resolveServerUrl());
  });

  it('should build web links on lobehub.com for the official server only', () => {
    expect(resolveWebUrl()).toBe('https://lobehub.com');

    process.env.LOBEHUB_SERVER = 'https://app.lobehub.com';
    expect(resolveWebUrl()).toBe('https://lobehub.com');

    process.env.LOBEHUB_SERVER = 'https://self-hosted.example.com/';
    expect(resolveWebUrl()).toBe('https://self-hosted.example.com');
  });

  it('should persist the active workspace and clear it back to personal', () => {
    const record = {
      identity: 'user:u1',
      serverUrl: 'https://api.lobehub.com',
      workspaceId: 'ws_abc123',
    };
    saveActiveWorkspace(record);

    expect(loadActiveWorkspace()).toEqual(record);
    // Kept out of settings.json, which is unlinked whenever all URLs default.
    expect(fs.existsSync(path.join(settingsDir, 'active-workspace'))).toBe(true);

    saveActiveWorkspace(null);

    expect(loadActiveWorkspace()).toBeUndefined();
    expect(fs.existsSync(path.join(settingsDir, 'active-workspace'))).toBe(false);
  });

  it('should ignore a corrupt active-workspace file instead of scoping to garbage', () => {
    fs.mkdirSync(settingsDir, { recursive: true });
    fs.writeFileSync(path.join(settingsDir, 'active-workspace'), 'not an id\n{"a":1}');

    expect(loadActiveWorkspace()).toBeUndefined();
  });

  // A record without the account/server it was chosen under cannot be checked
  // for staleness, so it must not be trusted.
  it.each([
    ['a missing identity', { serverUrl: 'https://app.lobehub.com', workspaceId: 'ws_1' }],
    ['a missing serverUrl', { identity: 'user:u1', workspaceId: 'ws_1' }],
    ['an id-shaped nothing', { identity: 'user:u1', serverUrl: 'https://x', workspaceId: 'a b' }],
  ])('should reject an active-workspace record with %s', (_label, record) => {
    fs.mkdirSync(settingsDir, { recursive: true });
    fs.writeFileSync(path.join(settingsDir, 'active-workspace'), JSON.stringify(record));

    expect(loadActiveWorkspace()).toBeUndefined();
  });

  it('should create a connectionId once and reuse it across calls', () => {
    const first = loadOrCreateConnectionId();
    expect(first).toMatch(/[\da-f-]{36}/);

    // Persisted in its own file, independent of settings.json.
    expect(fs.existsSync(path.join(settingsDir, 'connection-id'))).toBe(true);
    expect(loadOrCreateConnectionId()).toBe(first);
  });

  it('should keep the connectionId even when settings.json is cleared', () => {
    const id = loadOrCreateConnectionId();
    // Clearing official-server settings unlinks settings.json — connectionId must survive.
    saveSettings({ serverUrl: 'https://app.lobehub.com/' });

    expect(fs.existsSync(settingsFile)).toBe(false);
    expect(loadOrCreateConnectionId()).toBe(id);
  });
});

describe('resolveDeviceMetricsBacklogPath', () => {
  it('keeps custom device ids that differ only in punctuation in separate backlogs', () => {
    expect(resolveDeviceMetricsBacklogPath('prod/api')).not.toBe(
      resolveDeviceMetricsBacklogPath('prod:api'),
    );
  });
});
