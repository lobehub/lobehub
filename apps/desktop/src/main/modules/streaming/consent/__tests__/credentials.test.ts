import { describe, expect, it } from 'vitest';

import { type RecordBackend, type UnattendedViewer, UnattendedViewers } from '../unattendedViewers';
import { type SecretCodec, ViewerCredentials } from '../viewerCredentials';

const memory = <T>(): RecordBackend<T> & { value: Record<string, T> } => {
  const backend = {
    read: () => backend.value,
    value: {} as Record<string, T>,
    write: (value: Record<string, T>) => {
      backend.value = value;
    },
  };
  return backend;
};

describe('UnattendedViewers', () => {
  it('accepts only the credential issued to that device, and keeps only its hash', () => {
    const backend = memory<UnattendedViewer>();
    const viewers = new UnattendedViewers(backend);
    const credential = viewers.issue('laptop', 'MacBook Air', 1000);

    expect(credential).toMatch(/^[\w-]{43}$/);
    expect(JSON.stringify(backend.value)).not.toContain(credential);
    expect(viewers.verify('laptop', credential)).toBe(true);
    // A stolen account token lets someone claim the laptop's device id, not hold its credential.
    expect(viewers.verify('laptop', undefined)).toBe(false);
    expect(viewers.verify('laptop', 'guess')).toBe(false);
    expect(viewers.verify('desktop-pc', credential)).toBe(false);
    expect(viewers.verify('toString', credential)).toBe(false);
  });

  it('replaces the credential when the device is allowed again, and forgets it on revoke', () => {
    const viewers = new UnattendedViewers(memory());
    const first = viewers.issue('laptop', 'MacBook Air', 1000);
    const second = viewers.issue('laptop', 'MacBook Air', 2000);
    expect(viewers.verify('laptop', first)).toBe(false);
    expect(viewers.verify('laptop', second)).toBe(true);
    viewers.issue('pc', 'Gaming PC', 3000);
    expect(viewers.list()).toEqual([
      { deviceId: 'pc', grantedAt: 3000, name: 'Gaming PC' },
      { deviceId: 'laptop', grantedAt: 2000, name: 'MacBook Air' },
    ]);

    expect(viewers.revoke('laptop')).toBe(true);
    expect(viewers.revoke('laptop')).toBe(false);
    expect(viewers.verify('laptop', second)).toBe(false);
    expect(viewers.list().map((viewer) => viewer.deviceId)).toEqual(['pc']);
  });
});

describe('ViewerCredentials', () => {
  const codec = (available = true): SecretCodec => ({
    decrypt: (encrypted) => {
      const text = encrypted.toString();
      if (!text.startsWith('enc:')) throw new Error('cannot decrypt');
      return text.slice(4);
    },
    encrypt: (plain) => Buffer.from(`enc:${plain}`),
    isAvailable: () => available,
  });

  it('stores each publisher credential encrypted and reads it back', () => {
    const backend = memory<string>();
    const credentials = new ViewerCredentials(backend, codec());
    expect(credentials.save('mac', 'secret-1')).toBe(true);
    expect(backend.value.mac).not.toContain('secret-1');
    expect(credentials.get('mac')).toBe('secret-1');
    expect(credentials.get('other-mac')).toBeUndefined();
  });

  it('keeps nothing without secure storage', () => {
    const backend = memory<string>();
    expect(new ViewerCredentials(backend, codec(false)).save('mac', 'secret-1')).toBe(false);
    expect(backend.value).toEqual({});
  });

  it("reads every Mac's credential for the native viewer apps", () => {
    const backend = memory<string>();
    const credentials = new ViewerCredentials(backend, codec());
    credentials.save('air', 'secret-1');
    credentials.save('mini', 'secret-2');
    backend.value = { ...backend.value, broken: Buffer.from('garbage').toString('base64') };
    expect(credentials.all()).toEqual({ air: 'secret-1', mini: 'secret-2' });
  });

  it('drops a credential that no longer decrypts', () => {
    const backend = memory<string>();
    backend.value = { mac: Buffer.from('garbage').toString('base64') };
    const credentials = new ViewerCredentials(backend, codec());
    expect(credentials.get('mac')).toBeUndefined();
    expect(backend.value).toEqual({});
  });
});
