import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RemoteControlAccount } from '../remoteControlCondition';
import type { RemoteControlServiceState } from '../remoteControlService';
import {
  createRemoteControlSetup,
  DISABLE_CONTROL,
  elevatedInstallScript,
  ERROR_CANCELLED,
  parseIsAdmin,
  parseUserSid,
  REMOTE_CONTROL_DIR_ENV,
  REMOTE_CONTROL_PROGRAM,
  remoteControlShipped,
  type RunFile,
  UAC_WAIT_MS,
} from '../remoteControlSetup';

const SID = 'S-1-5-21-276037173-3605489368-3025963684-1001';
const platform = process.platform;

let calls: string[][];
let requests: Record<string, string>[];
let installExit: number;
let state: RemoteControlServiceState;
let saved: string | undefined;
let pinned: RemoteControlAccount | undefined;
let installTimeout: number | undefined;

const ACCOUNT: RemoteControlAccount = {
  gatewayUrl: 'wss://gateway.lobehub.com',
  serverUrl: 'https://app.lobehub.com',
  userId: 'user-1',
};

const run: RunFile = async (file, args, options) => {
  calls.push([file, ...args]);
  if (file === 'whoami.exe' && args[0] === '/user')
    return { exitCode: 0, output: `"innei-pc\\yi00o","${SID}"\r\n` };
  if (file === 'powershell.exe') {
    const script = args.at(-1)!;
    const requestFile = /--install "([^"]+)"/.exec(script)![1];
    requests.push(JSON.parse(readFileSync(requestFile, 'utf8')));
    installTimeout = options?.timeoutMs;
    if (installExit === 0) state = 'running';
    return { exitCode: installExit, output: '' };
  }
  if (file === 'sc.exe' && args[0] === 'start') {
    state = 'running';
    return { exitCode: 0, output: '' };
  }
  return { exitCode: 0, output: '' };
};

const make = (overrides: Partial<Parameters<typeof createRemoteControlSetup>[0]> = {}) =>
  createRemoteControlSetup({
    account: () => ACCOUNT,
    appDir: 'C:\\Program Files\\LobeHub\\resources\\remote-control',
    pinned: () => pinned,
    refresh: async () => state,
    reregister: vi.fn(async () => {}),
    run,
    saveInstall: (secret, account) => {
      saved = secret;
      pinned = account;
    },
    secret: () => saved,
    ...overrides,
  });

beforeEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' });
  calls = [];
  requests = [];
  installExit = 0;
  state = 'missing';
  saved = undefined;
  pinned = undefined;
  installTimeout = undefined;
});

afterEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform });
});

describe('createRemoteControlSetup', () => {
  it('installs through UAC with this user, this account and a fresh secret it keeps', async () => {
    const reregister = vi.fn(async () => {});
    const result = await make({ reregister }).enable();

    expect(result).toEqual({ ok: true });
    expect(requests).toEqual([
      {
        appDir: 'C:\\Program Files\\LobeHub\\resources\\remote-control',
        gatewayUrl: 'wss://gateway.lobehub.com',
        pipeSecret: saved,
        serverUrl: 'https://app.lobehub.com',
        userId: 'user-1',
        userSid: SID,
      },
    ]);
    expect(saved).toMatch(/^[\da-f]{64}$/);
    expect(pinned).toEqual(ACCOUNT);
    expect(reregister).toHaveBeenCalledOnce();
    // Long enough for someone to fetch an administrator to type the password.
    expect(installTimeout).toBe(UAC_WAIT_MS);
  });

  it('reports a No to UAC as denied, keeps no secret and leaves no request behind', async () => {
    installExit = ERROR_CANCELLED;
    let requestFile = '';
    const result = await make({
      run: async (file, args) => {
        if (file === 'powershell.exe') requestFile = /--install "([^"]+)"/.exec(args.at(-1)!)![1];
        return run(file, args);
      },
    }).enable();

    expect(result).toEqual({ ok: false, reason: 'denied' });
    expect(saved).toBeUndefined();
    expect(existsSync(requestFile)).toBe(false);
  });

  it('reports any other installer failure as failed', async () => {
    installExit = 1;

    expect(await make().enable()).toEqual({ ok: false, reason: 'failed' });
  });

  it('starts a service that was turned off again without UAC', async () => {
    state = 'stopped';
    saved = 'ab'.repeat(32);
    pinned = ACCOUNT;

    expect(await make().enable()).toEqual({ ok: true });
    expect(calls).toContainEqual(['sc.exe', 'start', 'LobeHubRemoteControl', '--enable']);
    expect(calls.some(([file]) => file === 'powershell.exe')).toBe(false);
  });

  it('installs again for the account signed in now when it was turned on for another', async () => {
    state = 'running';
    saved = 'ab'.repeat(32);
    pinned = { ...ACCOUNT, userId: 'user-0' };

    expect(await make().enable()).toEqual({ ok: true });
    expect(requests).toHaveLength(1);
    expect(requests[0].userId).toBe('user-1');
    expect(pinned).toEqual(ACCOUNT);
  });

  it('installs again when the app lost its secret, the pipe could not be proved otherwise', async () => {
    state = 'stopped';

    expect(await make().enable()).toEqual({ ok: true });
    expect(requests).toHaveLength(1);
  });

  it('needs a signed-in account', async () => {
    expect(await make({ account: () => undefined }).enable()).toEqual({
      ok: false,
      reason: 'not_signed_in',
    });
    expect(calls.some(([file]) => file === 'powershell.exe')).toBe(false);
  });

  it('turns off with the service control code, no UAC', async () => {
    state = 'stopped';
    expect(await make().disable()).toBe('stopped');
    expect(calls).toContainEqual([
      'sc.exe',
      'control',
      'LobeHubRemoteControl',
      String(DISABLE_CONTROL),
    ]);
  });
});

describe('elevatedInstallScript', () => {
  it('starts the installer through .NET, so a No to UAC keeps its Win32 error code', () => {
    const script = elevatedInstallScript("C:\\Bob's\\rc.exe", 'C:\\Users\\Bob Smith\\r.json');

    // Start-Process turns a refused prompt into an InvalidOperationException that no longer holds
    // the Win32Exception (measured, Windows PowerShell 5.1): ERROR_CANCELLED could never be told.
    expect(script).not.toContain('Start-Process');
    expect(script).toContain('[System.Diagnostics.Process]::Start($i)');
    expect(script).toContain("$i.Verb = 'runas'");
    expect(script).toContain("$i.FileName = 'C:\\Bob''s\\rc.exe'");
    // One argument however many spaces the path has.
    expect(script).toContain(`$i.Arguments = '--install "C:\\Users\\Bob Smith\\r.json"'`);
    expect(script).toContain(`NativeErrorCode -eq ${ERROR_CANCELLED}) { exit ${ERROR_CANCELLED} }`);
  });
});

describe('whoami parsing', () => {
  it('reads the SID and the Administrators group', () => {
    expect(parseUserSid(`"innei-pc\\yi00o","${SID}"`)).toBe(SID);
    expect(
      parseIsAdmin('"BUILTIN\\Administrators","Alias","S-1-5-32-544","Group used for deny only"'),
    ).toBe(true);
    expect(parseIsAdmin('"BUILTIN\\Users","Alias","S-1-5-32-545","Mandatory group"')).toBe(false);
  });
});

describe('remoteControlShipped', () => {
  it('is true only where the package carries the program', () => {
    const shipped = (file: string) =>
      file === path.join('/res', 'remote-control', REMOTE_CONTROL_PROGRAM);
    expect(remoteControlShipped('/res', {}, shipped)).toBe(true);
    // A build without LobeHub Cloud's sources ships none: remote control is not offered.
    expect(remoteControlShipped('/res', {}, () => false)).toBe(false);
  });

  it('looks where LOBEHUB_REMOTE_CONTROL_DIR points in development', () => {
    const shipped = (file: string) => file === path.join('/dev-rc', REMOTE_CONTROL_PROGRAM);
    expect(remoteControlShipped('/res', { [REMOTE_CONTROL_DIR_ENV]: '/dev-rc' }, shipped)).toBe(
      true,
    );
  });
});
