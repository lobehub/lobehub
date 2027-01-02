import { generateClientKey, sealSecret, utf8Encode } from '@lobechat/secret-channel';
import { safeStorage } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';
import type * as LocalTermModule from '@/modules/deviceSecret/localTerm';
import { LocalTermError } from '@/modules/deviceSecret/localTerm';
import { verifyStreamIdentity } from '@/modules/streaming/identity/crypto';

import DeviceSecretSrv from '../deviceSecretSrv';

const { keychain, localTerms, messageBox, platform, terminals } = vi.hoisted(() => ({
  keychain: { addSeed: vi.fn(), readSeed: vi.fn(), writeSeed: vi.fn() },
  localTerms: { findSession: vi.fn(), send: vi.fn() },
  messageBox: vi.fn(),
  platform: {
    hasAccessibilityAccess: vi.fn(),
    probeFocusedElement: vi.fn(),
    probeTerminalState: vi.fn(),
    typeIntoSecureField: vi.fn(),
  },
  terminals: { livePid: vi.fn(), writeBytes: vi.fn() },
}));

vi.mock('@lobechat/electron-mac-keychain', () => keychain);
vi.mock('electron', () => ({
  dialog: { showMessageBox: messageBox },
  safeStorage: {
    decryptString: (b: Buffer) => b.toString('utf8').replace(/^wrapped:/, ''),
    encryptString: (s: string) => Buffer.from(`wrapped:${s}`, 'utf8'),
    isEncryptionAvailable: () => true,
  },
}));
vi.mock('@/modules/deviceSecret/platform', () => platform);
vi.mock('@/modules/terminal/remote', () => ({ getRemoteTerminals: () => terminals }));
vi.mock('@/modules/deviceSecret/localTerm', async (importOriginal) => ({
  ...(await importOriginal<typeof LocalTermModule>()),
  getLocalTerms: () => localTerms,
}));
vi.mock('@/utils/user-agent', () => ({ setDesktopUserAgentHeader: vi.fn() }));
vi.mock('../gatewayConnectionSrv', () => ({ default: class GatewayConnectionService {} }));

const createService = () => {
  const store = new Map<string, unknown>();
  const app = {
    browserManager: { getMainWindow: () => undefined },
    getService: () => ({ getDeviceId: () => 'dev_a' }),
    i18n: {
      ns: () => (key: string, opts?: Record<string, string>) =>
        opts ? `${key} ${JSON.stringify(opts)}` : key,
    },
    storeManager: {
      get: (k: string) => store.get(k) ?? null,
      set: (k: string, v: unknown) => store.set(k, v),
    },
  } as unknown as App;
  return { service: new DeviceSecretSrv(app), store };
};

const sudoPrompt = {
  argv: ['sudo', '-v'],
  echo: false,
  foregroundCommand: '/usr/bin/sudo',
  lineMode: true,
};
const safariField = {
  app: { name: 'Safari', path: '/Applications/Safari.app' },
  focused: { role: 'AXTextField', subrole: 'AXSecureTextField' },
};

describe('DeviceSecretSrv', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    keychain.readSeed.mockReturnValue({ state: 'unavailable' });
    platform.hasAccessibilityAccess.mockReturnValue(true);
    terminals.livePid.mockReturnValue(42);
    localTerms.findSession.mockRejectedValue(new LocalTermError('not_found', 'none'));
    localTerms.send.mockResolvedValue(undefined);
  });

  it('keeps only the keychain-wrapped identity seed, and a stable fingerprint', () => {
    const { service, store } = createService();
    const identity = service.getIdentity();
    const stored = store.get('deviceSecretIdentity') as { publicKey: string; wrappedSeed: string };

    expect(identity).toMatchObject({ executorId: 'dev_a', identityPublicKey: stored.publicKey });
    expect(identity.identityKeyFp).toMatch(/^SHA256:/);
    expect(Buffer.from(stored.wrappedSeed, 'base64').toString()).toMatch(/^wrapped:/);
    expect(service.getIdentity().identityKeyFp).toBe(identity.identityKeyFp);
  });

  it('signs its part of a stream session with the identity it registers', () => {
    const { service } = createService();
    const fields = {
      fingerprint: 'sha-256 AA:BB',
      ownDeviceId: 'dev_a',
      peerDeviceId: 'dev_b',
      role: 'publisher' as const,
      sessionId: 'session-1',
    };
    const identity = service.signStreamIdentity(fields);

    expect(identity.publicKey).toBe(service.getIdentity().identityPublicKey);
    expect(verifyStreamIdentity(fields, identity)).toBe(true);
  });

  describe('the identity shared with the other app on this machine', () => {
    /** One keychain group, as both apps see it. */
    const shareKeychain = () => {
      let stored: Uint8Array | undefined;
      keychain.readSeed.mockImplementation(() =>
        stored ? { seed: Buffer.from(stored), state: 'found' } : { state: 'empty' },
      );
      keychain.addSeed.mockImplementation((seed: Uint8Array) => {
        stored ??= Uint8Array.from(seed);
      });
      keychain.writeSeed.mockImplementation((seed: Uint8Array) => {
        stored = Uint8Array.from(seed);
      });
    };

    it('gives both apps one fingerprint, before and after a rotation', () => {
      shareKeychain();
      const first = createService().service;
      const second = createService().service;
      const before = first.getIdentity().identityKeyFp;
      expect(second.getIdentity().identityKeyFp).toBe(before);

      const rotated = first.rotateIdentity().identityKeyFp;
      expect(rotated).not.toBe(before);
      expect(second.getIdentity().identityKeyFp).toBe(rotated);
    });

    it('moves the per-app identity into the shared keychain, so existing pins keep working', () => {
      const { service } = createService();
      const before = service.getIdentity().identityKeyFp;
      shareKeychain();
      expect(service.getIdentity().identityKeyFp).toBe(before);
      expect(createService().service.getIdentity().identityKeyFp).toBe(before);
    });

    it('fails instead of replacing a per-app identity it cannot decrypt', () => {
      const { service } = createService();
      service.getIdentity();
      shareKeychain();
      vi.spyOn(safeStorage, 'decryptString').mockImplementationOnce(() => {
        throw new Error('cannot decrypt');
      });
      expect(() => service.getIdentity()).toThrow('cannot decrypt');
      expect(keychain.addSeed).not.toHaveBeenCalled();
    });

    it('fails instead of taking another identity when the shared keychain cannot be read', () => {
      const { service, store } = createService();
      keychain.readSeed.mockImplementation(() => {
        throw new Error('OSStatus -25308');
      });
      expect(() => service.getIdentity()).toThrow(/-25308/);
      expect(() => service.rotateIdentity()).toThrow(/-25308/);
      expect(store.has('deviceSecretIdentity')).toBe(false);
    });
  });

  it('asks for a sudo password bound to the command, then types it once with Enter', async () => {
    const { service } = createService();
    const { identityKeyFp } = service.getIdentity();
    platform.probeTerminalState.mockResolvedValue(sudoPrompt);

    const request = await service.requestForTerminal({
      label: 'sudo',
      runId: 'op_1',
      terminalId: 'term_1',
    });
    expect(request.target).toMatchObject({ argvDisplay: 'sudo -v', kind: 'sudo' });
    expect(request.requester.runId).toBe('op_1');

    const envelope = await sealSecret({
      request,
      secret: utf8Encode('hunter2'),
      trust: { pinnedFingerprint: identityKeyFp },
    });
    const handle = await service.deliver(envelope);
    expect(JSON.stringify(handle)).not.toContain('hunter2');

    const written: string[] = [];
    terminals.writeBytes.mockImplementation((_id: string, bytes: Uint8Array) =>
      written.push(new TextDecoder().decode(bytes)),
    );
    expect((await service.typeIntoTerminal(handle.handle, 'term_1')).ok).toBe(true);
    expect(written).toEqual(['hunter2', '\r']);
    expect((await service.typeIntoTerminal(handle.handle, 'term_1')).ok).toBe(false);
  });

  it('signs as the workspace device id a share connection passes, with the same identity key', async () => {
    const { service } = createService();
    const { identityKeyFp } = service.getIdentity();
    platform.probeTerminalState.mockResolvedValue(sudoPrompt);

    const request = (await service.gatewayDeps().create({
      executorId: 'dev_ws',
      label: 'sudo',
      runId: 'op_1',
      target: 'terminal',
      terminalId: 'term_1',
    })) as Awaited<ReturnType<typeof service.requestForTerminal>>;
    expect(request.executor.executorId).toBe('dev_ws');
    expect(request.executor.identityKeyFp).toBe(identityKeyFp);

    const personal = await service.requestForTerminal({
      label: 'sudo',
      runId: 'op_1',
      terminalId: 'term_1',
    });
    expect(personal.executor.executorId).toBe('dev_a');
  });

  it('refuses a terminal now running another command, and keeps the secret for the right one', async () => {
    const { service } = createService();
    platform.probeTerminalState.mockResolvedValue(sudoPrompt);
    const request = await service.requestForTerminal({
      label: 'sudo',
      runId: 'op_1',
      terminalId: 't',
    });
    const { handle } = await service.deliver(
      await sealSecret({ request, secret: utf8Encode('pw') }),
    );

    platform.probeTerminalState.mockResolvedValue({
      ...sudoPrompt,
      argv: ['sudo', 'rm', '-rf', '/'],
    });
    const refused = await service.typeIntoTerminal(handle, 't');
    expect(refused).toMatchObject({ ok: false });
    expect(refused.message).toMatch(/different command/);
    expect(terminals.writeBytes).not.toHaveBeenCalled();

    platform.probeTerminalState.mockResolvedValue(sudoPrompt);
    expect((await service.typeIntoTerminal(handle, 't')).ok).toBe(true);
  });

  it('does not ask while the terminal is not at a password prompt', async () => {
    const { service } = createService();
    platform.probeTerminalState.mockResolvedValue({
      argv: ['cat'],
      echo: true,
      foregroundCommand: 'cat',
      lineMode: true,
    });
    await expect(
      service.requestForTerminal({ label: 'x', runId: 'op_1', terminalId: 't' }),
    ).rejects.toThrow(/not a password prompt/);
  });

  it('asks for the password of any command at a hidden prompt, from a paired client', async () => {
    const { service } = createService();
    platform.probeTerminalState.mockResolvedValue({
      argv: ['/opt/bin/auv', 'devices', 'access', 'enrollments', 'add'],
      echo: false,
      foregroundCommand: '/opt/bin/auv',
      lineMode: true,
    });
    const request = await service.requestForTerminal({
      label: 'Mac login password',
      runId: 'op_1',
      terminalId: 't',
    });
    expect(request.target.kind).toBe('pty-prompt');
    // The person judges the command, so the card names it and says it is not a standard one.
    expect(request.purpose.systemObserved).toContain('/opt/bin/auv devices access enrollments add');
    expect(request.purpose.systemObserved).toContain('only if you recognise the command');

    const phone = await generateClientKey();
    const seal = () => sealSecret({ request, secret: utf8Encode('pw'), sender: phone });
    await expect(service.deliver(await seal())).rejects.toMatchObject({ code: 'UNKNOWN_SENDER' });
    service.pairClient(phone.publicKey);
    const { handle } = await service.deliver(await seal());
    expect((await service.typeIntoTerminal(handle, 't')).ok).toBe(true);
  });

  it('takes a password-field secret only from a paired client, and types it only in the same app', async () => {
    const { service } = createService();
    platform.probeFocusedElement.mockResolvedValue(safariField);
    const request = await service.requestForSecureField({ label: 'Login', runId: 'op_1' });

    const stranger = await generateClientKey();
    await expect(
      service.deliver(await sealSecret({ request, secret: utf8Encode('pw'), sender: stranger })),
    ).rejects.toMatchObject({ code: 'UNKNOWN_SENDER' });

    const phone = await generateClientKey();
    expect(service.pairClient(phone.publicKey)).toMatch(/^SHA256:/);
    const { handle } = await service.deliver(
      await sealSecret({ request, secret: utf8Encode('pw'), sender: phone }),
    );

    platform.probeFocusedElement.mockResolvedValue({
      ...safariField,
      app: { name: 'Notes', path: '/System/Applications/Notes.app' },
    });
    expect((await service.typeIntoSecureField(handle)).ok).toBe(false);
    expect(platform.typeIntoSecureField).not.toHaveBeenCalled();

    platform.probeFocusedElement.mockResolvedValue(safariField);
    let typed = '';
    platform.typeIntoSecureField.mockImplementation(async (bytes: Uint8Array) => {
      typed = new TextDecoder().decode(bytes);
      return { ...safariField, typed: true };
    });
    expect((await service.typeIntoSecureField(handle)).ok).toBe(true);
    expect(typed).toBe('pw');
    expect(platform.typeIntoSecureField.mock.calls[0][1]).toEqual({
      expectApp: '/Applications/Safari.app',
    });
  });

  it('says Accessibility permission is missing instead of blaming the focused input', async () => {
    const { service } = createService();
    platform.hasAccessibilityAccess.mockReturnValue(false);
    await expect(service.requestForSecureField({ label: 'Login', runId: 'op_1' })).rejects.toThrow(
      /Accessibility/,
    );
    expect(platform.probeFocusedElement).not.toHaveBeenCalled();
  });

  it('drops pending requests on identity rotation, so their envelopes no longer open', async () => {
    const { service } = createService();
    const before = service.getIdentity().identityKeyFp;
    platform.probeTerminalState.mockResolvedValue(sudoPrompt);
    const request = await service.requestForTerminal({
      label: 'sudo',
      runId: 'op_1',
      terminalId: 't',
    });
    const envelope = await sealSecret({ request, secret: utf8Encode('pw') });

    expect(service.rotateIdentity().identityKeyFp).not.toBe(before);
    await expect(service.deliver(envelope)).rejects.toMatchObject({ code: 'unknown_request' });
  });

  it('types only for the run that asked, and routes by what the request named', async () => {
    const { service } = createService();
    platform.probeTerminalState.mockResolvedValue(sudoPrompt);
    const deps = service.gatewayDeps();
    const request = (await deps.create({
      label: 'sudo',
      runId: 'op_1',
      target: 'terminal',
      terminalId: 't',
    })) as Awaited<ReturnType<typeof service.requestForTerminal>>;
    const { handle } = await deps.deliver({
      envelope: await sealSecret({ request, secret: utf8Encode('pw') }),
    });

    expect(await deps.type({ handle, runId: 'op_other', terminalId: 't' })).toMatchObject({
      message: expect.stringMatching(/another run/),
      ok: false,
    });
    expect(await deps.type({ handle, runId: 'op_1' })).toMatchObject({
      message: expect.stringMatching(/terminal/),
      ok: false,
    });
    expect((await deps.type({ handle, runId: 'op_1', terminalId: 't' })).ok).toBe(true);
    expect(terminals.writeBytes).toHaveBeenCalledTimes(2);
  });

  it('refuses a malformed envelope and cancels a request through the gateway deps', async () => {
    const { service } = createService();
    const deps = service.gatewayDeps();
    await expect(deps.deliver({ envelope: { ct: 'x' } })).rejects.toThrow(/Malformed/);

    platform.probeTerminalState.mockResolvedValue(sudoPrompt);
    const request = (await deps.create({
      label: 'sudo',
      runId: 'op_1',
      target: 'terminal',
      terminalId: 't',
    })) as Awaited<ReturnType<typeof service.requestForTerminal>>;
    expect(await deps.cancel({ requestId: request.id })).toBe(true);
    await expect(
      deps.deliver({ envelope: await sealSecret({ request, secret: utf8Encode('pw') }) }),
    ).rejects.toMatchObject({ code: 'unknown_request' });
  });

  it('registers its identity with the server on connect, and never throws', async () => {
    const { service } = createService();
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await service.registerIdentity({ serverUrl: 'https://app.example', token: 'tok' });
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('https://app.example/trpc/lambda/channel.deviceSecret.registerIdentity');
      const { identityKeyFp, identityPublicKey } = service.getIdentity();
      expect(JSON.parse(init.body as string)).toEqual({
        json: {
          deviceId: 'dev_a',
          executorName: expect.any(String),
          identityKeyFp,
          identityPublicKey,
        },
      });

      await service.registerIdentity(
        { serverUrl: 'https://app.example', token: 'tok' },
        { deviceId: 'dev_ws', workspaceId: 'ws_1' },
      );
      const [, wsInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
      expect((wsInit.headers as Record<string, string>)['X-Workspace-Id']).toBe('ws_1');
      expect(JSON.parse(wsInit.body as string).json).toEqual({
        deviceId: 'dev_ws',
        executorName: expect.any(String),
        identityKeyFp,
        identityPublicKey,
      });

      fetchMock.mockRejectedValueOnce(new Error('offline'));
      await expect(
        service.registerIdentity({ serverUrl: 'https://app.example', token: 'tok' }),
      ).resolves.toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('pairs a client only when the person allows it, showing the code the client shows', async () => {
    const { pairingCode, formatPairingCode } = await import('@lobechat/secret-channel');
    const { service } = createService();
    const phone = await generateClientKey();
    const code = formatPairingCode(
      pairingCode(phone.publicKey, service.getIdentity().identityKeyFp),
    );

    messageBox.mockResolvedValueOnce({ response: 1 });
    await expect(
      service.gatewayDeps().pair({ clientName: 'Chrome', clientPublicKey: phone.publicKey }),
    ).resolves.toEqual({ paired: false });
    expect(messageBox.mock.calls[0][0].detail).toContain(code);
    expect(messageBox.mock.calls[0][0].message).toContain('Chrome');

    messageBox.mockResolvedValueOnce({ response: 0 });
    await expect(
      service.gatewayDeps().pair({ clientName: 'Chrome', clientPublicKey: phone.publicKey }),
    ).resolves.toEqual({ paired: true });
    // Already paired: no second prompt.
    await expect(
      service.gatewayDeps().pair({ clientName: 'Chrome', clientPublicKey: phone.publicKey }),
    ).resolves.toEqual({ paired: true });
    expect(messageBox).toHaveBeenCalledTimes(2);
  });

  it('lists paired clients by the name they paired with, and forgets it on removal', async () => {
    const { service, store } = createService();
    const chrome = await generateClientKey();
    const legacy = await generateClientKey();
    // A client paired before names were kept has only its key.
    store.set('deviceSecretPairedClients', [legacy.publicKey]);

    messageBox.mockResolvedValueOnce({ response: 0 });
    await service
      .gatewayDeps()
      .pair({ clientName: ' Arvin 的 Chrome ', clientPublicKey: chrome.publicKey });

    const settings = service.getSettings();
    expect(settings.identityCode).toMatch(/^[\dA-F]{4}(-[\dA-F]{4}){4}$/);
    expect(settings.pairedClients).toEqual([
      expect.objectContaining({
        name: 'Arvin 的 Chrome',
        pairedAt: expect.any(Number),
        publicKey: chrome.publicKey,
      }),
      expect.objectContaining({
        name: undefined,
        pairedAt: undefined,
        publicKey: legacy.publicKey,
      }),
    ]);
    expect(settings.pairedClients[0].fingerprint).toMatch(/^SHA256:/);

    expect(service.unpairClient(chrome.publicKey)).toBe(true);
    expect(service.listPairedClients().map((c) => c.publicKey)).toEqual([legacy.publicKey]);
    expect(store.get('deviceSecretPairedClientInfo')).toEqual({});
  });

  it('shows a new identity code after a reset', () => {
    const { service } = createService();
    const before = service.getSettings().identityCode;
    service.rotateIdentity();
    expect(service.getSettings().identityCode).not.toBe(before);
  });

  describe('an `lh term` session on this machine', () => {
    const sudoTest = { name: 'sudo-test', pid: 77, status: 'running' };

    beforeEach(() => {
      terminals.livePid.mockReturnValue(undefined);
      localTerms.findSession.mockResolvedValue(sudoTest);
    });

    const askAndDeliver = async (service: DeviceSecretSrv, secret = 'hunter2') => {
      const request = await service.requestForTerminal({
        label: 'sudo password',
        runId: 'op_1',
        terminalId: 'sudo-test',
      });
      return {
        request,
        ...(await service.deliver(await sealSecret({ request, secret: utf8Encode(secret) }))),
      };
    };

    it('asks for the prompt of a session named by its `lh term` name, probing its pid', async () => {
      const { service } = createService();
      platform.probeTerminalState.mockResolvedValue(sudoPrompt);

      const { request } = await askAndDeliver(service);

      expect(localTerms.findSession).toHaveBeenCalledWith('sudo-test');
      expect(platform.probeTerminalState).toHaveBeenCalledWith(77);
      expect(request.target).toMatchObject({ argvDisplay: 'sudo -v', kind: 'sudo' });
      expect(request.purpose.systemObserved).toBe(
        '`sudo -v` is waiting for a password in an `lh term` session on this device',
      );
    });

    it('types the secret and then Enter in two sends, so the host never holds it as a typed line', async () => {
      const { service } = createService();
      platform.probeTerminalState.mockResolvedValue(sudoPrompt);
      const { handle } = await askAndDeliver(service);

      expect(await service.typeIntoTerminal(handle, 'sudo-test')).toEqual({
        message: 'Typed the secret at the terminal password prompt.',
        ok: true,
      });
      expect(localTerms.send.mock.calls).toEqual([
        ['sudo-test', { text: 'hunter2' }],
        ['sudo-test', { enter: true }],
      ]);
      expect(terminals.writeBytes).not.toHaveBeenCalled();
      expect((await service.typeIntoTerminal(handle, 'sudo-test')).ok).toBe(false);
    });

    it('says when no terminal or session has that name', async () => {
      const { service } = createService();
      localTerms.findSession.mockRejectedValue(new LocalTermError('not_found', 'none'));
      await expect(
        service.requestForTerminal({ label: 'x', runId: 'op_1', terminalId: 'nope' }),
      ).rejects.toThrow('No device terminal or `lh term` session is named "nope".');
      expect(platform.probeTerminalState).not.toHaveBeenCalled();
    });

    it('refuses a session that is not at a password prompt, and types nothing into it', async () => {
      const { service } = createService();
      platform.probeTerminalState.mockResolvedValue(sudoPrompt);
      const { handle } = await askAndDeliver(service);

      platform.probeTerminalState.mockResolvedValue({
        argv: ['zsh'],
        echo: true,
        foregroundCommand: 'zsh',
      });
      await expect(
        service.requestForTerminal({ label: 'x', runId: 'op_1', terminalId: 'sudo-test' }),
      ).rejects.toThrow(/not a password prompt/);
      expect((await service.typeIntoTerminal(handle, 'sudo-test')).ok).toBe(false);
      expect(localTerms.send).not.toHaveBeenCalled();

      // Still usable once the prompt is back.
      platform.probeTerminalState.mockResolvedValue(sudoPrompt);
      expect((await service.typeIntoTerminal(handle, 'sudo-test')).ok).toBe(true);
    });

    it('says plainly when the `lh term` host cannot be reached', async () => {
      const { service } = createService();
      localTerms.findSession.mockRejectedValue(
        new LocalTermError('host_unavailable', 'No `lh term` host is running on this machine.'),
      );
      await expect(
        service.requestForTerminal({ label: 'x', runId: 'op_1', terminalId: 'sudo-test' }),
      ).rejects.toThrow(
        'No device terminal is named "sudo-test", and the `lh term` sessions on this machine could not be read: No `lh term` host is running on this machine.',
      );
    });

    it('does not type into a new session that took the name after the check', async () => {
      const { service } = createService();
      platform.probeTerminalState.mockResolvedValue(sudoPrompt);
      const { handle } = await askAndDeliver(service);

      localTerms.findSession
        .mockResolvedValueOnce(sudoTest)
        .mockResolvedValueOnce({ ...sudoTest, pid: 78 });
      expect(await service.typeIntoTerminal(handle, 'sudo-test')).toMatchObject({
        message: expect.stringMatching(/changed/),
        ok: false,
      });
      expect(localTerms.send).not.toHaveBeenCalled();
    });

    it('reports a send that failed without the secret in the message', async () => {
      const { service } = createService();
      platform.probeTerminalState.mockResolvedValue(sudoPrompt);
      const { handle } = await askAndDeliver(service);
      localTerms.send.mockRejectedValueOnce(
        new LocalTermError('host_unavailable', 'The `lh term` host closed the connection.'),
      );

      const result = await service.typeIntoTerminal(handle, 'sudo-test');
      expect(result.ok).toBe(false);
      expect(result.message).toMatch(/used up/);
      expect(result.message).not.toContain('hunter2');
    });

    it('prefers a device terminal this app opened over a session with the same name', async () => {
      const { service } = createService();
      terminals.livePid.mockReturnValue(42);
      platform.probeTerminalState.mockResolvedValue(sudoPrompt);
      const { handle } = await askAndDeliver(service);

      expect((await service.typeIntoTerminal(handle, 'sudo-test')).ok).toBe(true);
      expect(platform.probeTerminalState).toHaveBeenCalledWith(42);
      expect(localTerms.findSession).not.toHaveBeenCalled();
      expect(terminals.writeBytes).toHaveBeenCalledTimes(2);
    });
  });
});
