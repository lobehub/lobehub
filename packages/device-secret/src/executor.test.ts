import {
  ASC_SUITE_AUTH,
  fingerprintClientKey,
  generateClientKey,
  generateIdentity,
  pairedClientsFrom,
  sealSecret,
  utf8Encode,
} from '@lobechat/secret-channel';
import { describe, expect, it } from 'vitest';

import { SecretExecutor } from './executor';
import { checkBoundTarget, secureFieldTarget, terminalTarget } from './target';

const sudo = terminalTarget({ argv: ['sudo', '-v'], exePath: '/usr/bin/sudo' });
const field = secureFieldTarget({ appName: 'Safari', exePath: '/Applications/Safari.app' });

const setup = (opts: { now?: () => number; paired?: string[] } = {}) => {
  const identity = generateIdentity();
  const executor = new SecretExecutor({
    identity: () => identity,
    now: opts.now,
    pairedClients: () => pairedClientsFrom(opts.paired ?? []),
    profile: () => ({ executorId: 'dev_1', executorName: 'Test Mac' }),
  });
  return { executor, identity };
};

const ask = (executor: SecretExecutor, target = sudo) =>
  executor.createRequest({
    label: 'sudo password',
    runId: 'op_1',
    systemObserved: `${target.argvDisplay} is waiting for a password`,
    target,
  });

const reveal = (
  executor: SecretExecutor,
  handle: string,
  usage: 'type:secure-field' | 'type:terminal-password',
) => executor.vault.consume(handle, usage, (bytes) => new TextDecoder().decode(bytes));

describe('SecretExecutor', () => {
  it('opens a sudo secret sealed to its signed request once, into the vault', async () => {
    const { executor, identity } = setup();
    const request = await ask(executor);
    expect(request.suite).toBeUndefined(); // sudo checks the value: Base suite, no pairing needed

    const envelope = await sealSecret({
      request,
      secret: utf8Encode('hunter2'),
      trust: { pinnedFingerprint: request.executor.identityKeyFp },
    });
    expect(request.executor.identityPublicKey).toBe(identity.publicKey);

    const handle = await executor.deliver(envelope);
    expect(JSON.stringify(handle)).not.toContain('hunter2');
    expect(handle.usage).toBe('type:terminal-password');
    expect(executor.vault.describe(handle.handle)?.runId).toBe('op_1');
    expect(executor.vault.describe(handle.handle)?.target).toEqual({
      argvHash: sudo.argvHash,
      exePath: '/usr/bin/sudo',
      kind: 'sudo',
    });
    expect(await reveal(executor, handle.handle, 'type:terminal-password')).toBe('hunter2');

    // The recipient is gone: the same envelope cannot be opened again.
    await expect(executor.deliver(envelope)).rejects.toMatchObject({ code: 'unknown_request' });
  });

  it('lets a client refuse a request the relay changed or that another identity signed', async () => {
    const { executor } = setup();
    const request = await ask(executor);

    const swapped = { ...request, target: { ...request.target, exePath: '/tmp/fake-sudo' } };
    await expect(sealSecret({ request: swapped, secret: utf8Encode('x') })).rejects.toMatchObject({
      code: 'BAD_SIGNATURE',
    });

    const other = setup();
    const otherRequest = await ask(other.executor);
    await expect(
      sealSecret({
        request: otherRequest,
        secret: utf8Encode('x'),
        trust: { pinnedFingerprint: request.executor.identityKeyFp },
      }),
    ).rejects.toMatchObject({ code: 'FINGERPRINT_MISMATCH' });
  });

  it('opens an envelope only against the copy it signed, not one sent back to it', async () => {
    const { executor } = setup();
    const request = await ask(executor);
    const envelope = await sealSecret({ request, secret: utf8Encode('pw') });

    await expect(
      executor.deliver({ ...envelope, requestId: 'someone-else' }),
    ).rejects.toMatchObject({ code: 'unknown_request' });
    // A refused id leaves the real request answerable.
    expect((await executor.deliver(envelope)).usage).toBe('type:terminal-password');
  });

  it('requires a paired client for a password field, and an unpaired one does not use it up', async () => {
    const paired = await generateClientKey();
    const stranger = await generateClientKey();
    const { executor } = setup({ paired: [paired.publicKey] });
    const request = await ask(executor, field);
    expect(request.suite).toBe(ASC_SUITE_AUTH);

    await expect(sealSecret({ request, secret: utf8Encode('pw') })).rejects.toMatchObject({
      code: 'SENDER_AUTH_REQUIRED',
    });
    const fromStranger = await sealSecret({ request, secret: utf8Encode('pw'), sender: stranger });
    await expect(executor.deliver(fromStranger)).rejects.toMatchObject({ code: 'UNKNOWN_SENDER' });

    const fromPaired = await sealSecret({ request, secret: utf8Encode('pw'), sender: paired });
    expect(fromPaired.sender).toBe(fingerprintClientKey(paired.publicKey));
    const handle = await executor.deliver(fromPaired);
    expect(await reveal(executor, handle.handle, 'type:secure-field')).toBe('pw');
  });

  it('refuses an expired request and drops its key', async () => {
    let now = 1_000_000;
    const { executor } = setup({ now: () => now });
    const request = await ask(executor);
    const envelope = await sealSecret({ now, request, secret: utf8Encode('pw') });

    now = request.expiresAt + 1;
    await expect(executor.deliver(envelope)).rejects.toMatchObject({ code: 'unknown_request' });
    expect(executor.pendingCount).toBe(0);
  });

  it('refuses a target it cannot type into, and drops cancelled requests', async () => {
    const { executor } = setup();
    await expect(ask(executor, { ...sudo, kind: 'oauth' })).rejects.toMatchObject({
      code: 'unsupported_target',
    });

    const request = await ask(executor);
    expect(executor.cancel(request.id)).toBe(true);
    const envelope = await sealSecret({ request, secret: utf8Encode('pw') });
    await expect(executor.deliver(envelope)).rejects.toMatchObject({ code: 'unknown_request' });
  });

  it('clears pending requests and held secrets together', async () => {
    const { executor } = setup();
    const request = await ask(executor);
    const handle = await executor.deliver(await sealSecret({ request, secret: utf8Encode('pw') }));
    await ask(executor);

    executor.clear();
    expect(executor.pendingCount).toBe(0);
    expect(executor.vault.has(handle.handle)).toBe(false);
  });
});

describe('checkBoundTarget', () => {
  it('accepts the same target and refuses a changed command or program', () => {
    const bound = { argvHash: sudo.argvHash, exePath: sudo.exePath, kind: sudo.kind };
    expect(checkBoundTarget(bound, sudo).ok).toBe(true);
    expect(
      checkBoundTarget(
        bound,
        terminalTarget({ argv: ['sudo', 'rm', '-rf', '/'], exePath: '/usr/bin/sudo' }),
      ).ok,
    ).toBe(false);
    expect(checkBoundTarget(bound, terminalTarget({ argv: ['cat'], exePath: '/bin/cat' })).ok).toBe(
      false,
    );
    expect(checkBoundTarget(bound, undefined).ok).toBe(false);
  });

  it('maps terminal programs to ASC target kinds', () => {
    expect(terminalTarget({ argv: ['ssh', 'host'], exePath: '/usr/bin/ssh' }).kind).toBe('ssh');
    expect(terminalTarget({ argv: ['passwd'], exePath: '/usr/bin/passwd' }).kind).toBe(
      'pty-prompt',
    );
  });
});

describe('pairingCode', () => {
  it('is the same six digits on both sides, and changes when either key does', async () => {
    const { formatPairingCode, pairingCode } = await import('./pairing');
    const client = await generateClientKey();
    const other = await generateClientKey();
    const code = pairingCode(client.publicKey, 'SHA256:device');
    expect(code).toMatch(/^\d{6}$/);
    expect(pairingCode(client.publicKey, 'SHA256:device')).toBe(code);
    expect(pairingCode(other.publicKey, 'SHA256:device')).not.toBe(code);
    expect(pairingCode(client.publicKey, 'SHA256:other')).not.toBe(code);
    expect(formatPairingCode('012345')).toBe('012 345');
  });
});
