import { describe, expect, it } from 'vitest';

import { checkSecureFieldTarget, checkTerminalPasswordTarget } from './guards';
import type { VaultError } from './vault';
import { SecretVault } from './vault';

const bytesOf = (s: string) => new TextEncoder().encode(s);

describe('SecretVault', () => {
  it('lets a secret be used once and zeroes it afterwards', async () => {
    const vault = new SecretVault(() => 0);
    const bytes = bytesOf('pw');
    const { handle } = vault.put(bytes, { expiresAt: 10, usage: 'type:secure-field' });
    expect(handle).toMatch(/^secret:\/\//);

    const seen = await vault.consume(handle, 'type:secure-field', (b) =>
      new TextDecoder().decode(b),
    );
    expect(seen).toBe('pw');
    expect([...bytes]).toEqual([0, 0]);

    const second = await vault.consume(handle, 'type:secure-field', () => 'x').catch((e) => e);
    expect((second as VaultError).code).toBe('unknown_handle');
  });

  it('zeroes the secret even when its use fails, and does not allow a retry', async () => {
    const vault = new SecretVault(() => 0);
    const bytes = bytesOf('pw');
    const { handle } = vault.put(bytes, { expiresAt: 10, usage: 'type:secure-field' });
    await expect(
      vault.consume(handle, 'type:secure-field', () => {
        throw new Error('typing failed');
      }),
    ).rejects.toThrow('typing failed');
    expect([...bytes]).toEqual([0, 0]);
    expect(vault.has(handle)).toBe(false);
  });

  it('refuses a use the secret was not issued for and keeps it', async () => {
    const vault = new SecretVault(() => 0);
    const { handle } = vault.put(bytesOf('pw'), { expiresAt: 10, usage: 'type:secure-field' });
    const error = await vault.consume(handle, 'type:terminal-password', () => 1).catch((e) => e);
    expect((error as VaultError).code).toBe('usage_not_allowed');
    expect(vault.has(handle)).toBe(true);
  });

  it('zeroes secrets on expiry and on clear', () => {
    let now = 0;
    const vault = new SecretVault(() => now);
    const a = bytesOf('aa');
    const b = bytesOf('bb');
    vault.put(a, { expiresAt: 5, usage: 'type:secure-field' });
    vault.put(b, { expiresAt: 50, usage: 'type:secure-field' });

    now = 5;
    expect(vault.size).toBe(1);
    expect([...a]).toEqual([0, 0]);

    vault.clear();
    expect(vault.size).toBe(0);
    expect([...b]).toEqual([0, 0]);
  });
});

describe('typing guards', () => {
  it('only allows the system password field', () => {
    expect(checkSecureFieldTarget({ role: 'AXTextField', subrole: 'AXSecureTextField' }).ok).toBe(
      true,
    );
    expect(checkSecureFieldTarget({ role: 'AXTextField' }).ok).toBe(false);
    expect(checkSecureFieldTarget(undefined).ok).toBe(false);
  });

  it('only allows a password program with echo off', () => {
    expect(
      checkTerminalPasswordTarget({ echo: false, foregroundCommand: '/usr/bin/sudo' }).ok,
    ).toBe(true);
    // A fake prompt such as `cat` must be refused even with echo off (stty -echo; cat).
    expect(checkTerminalPasswordTarget({ echo: false, foregroundCommand: 'cat' }).ok).toBe(false);
    // sudo that has not reached its prompt yet still echoes.
    expect(checkTerminalPasswordTarget({ echo: true, foregroundCommand: 'sudo' }).ok).toBe(false);
    expect(checkTerminalPasswordTarget(undefined).ok).toBe(false);
  });

  it('never puts anything but the program name in the refusal', () => {
    const { reason } = checkTerminalPasswordTarget({
      echo: false,
      foregroundCommand: 'bash -c echo leaked',
    });
    expect(reason).not.toContain('leaked');
  });
});
