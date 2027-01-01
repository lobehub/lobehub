import { describe, expect, it } from 'vitest';

import { type RecordBackend, type UnattendedViewer, UnattendedViewers } from '../unattendedViewers';
import { type SecretCodec, ViewerCredentials } from '../viewerCredentials';

const KEY = 'A'.repeat(43);
const OTHER_KEY = 'B'.repeat(43);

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
    const credential = viewers.issue('laptop', 'MacBook Air', KEY, 1000);

    expect(credential).toMatch(/^[\w-]{43}$/);
    expect(JSON.stringify(backend.value)).not.toContain(credential);
    expect(viewers.verify('laptop', credential, KEY)).toBe(true);
    // A stolen account token lets someone claim the laptop's device id, not hold its credential.
    expect(viewers.verify('laptop', undefined, KEY)).toBe(false);
    expect(viewers.verify('laptop', 'guess', KEY)).toBe(false);
    expect(viewers.verify('desktop-pc', credential, KEY)).toBe(false);
    expect(viewers.verify('toString', credential, KEY)).toBe(false);
  });

  it('accepts the credential only from the key it was issued to', () => {
    const viewers = new UnattendedViewers(memory());
    const credential = viewers.issue('laptop', 'MacBook Air', KEY, 1000);
    // Someone who copied the credential still cannot sign as the laptop.
    expect(viewers.verify('laptop', credential, OTHER_KEY)).toBe(false);
    expect(viewers.verify('laptop', credential, undefined)).toBe(false);
  });

  it('drops every credential issued before they were bound to a key', () => {
    const backend = memory<UnattendedViewer>();
    const viewers = new UnattendedViewers(backend);
    const credential = viewers.issue('pc', 'Gaming PC', KEY, 1000);
    backend.value = {
      ...backend.value,
      laptop: { grantedAt: 500, hash: 'a'.repeat(64), name: 'MacBook Air' } as UnattendedViewer,
    };

    expect(viewers.list().map((viewer) => viewer.deviceId)).toEqual(['pc']);
    viewers.pruneLegacy();
    expect(Object.keys(backend.value)).toEqual(['pc']);
    expect(viewers.verify('pc', credential, KEY)).toBe(true);
  });

  it('replaces the credential when the device is allowed again, and forgets it on revoke', () => {
    const viewers = new UnattendedViewers(memory());
    const first = viewers.issue('laptop', 'MacBook Air', KEY, 1000);
    const second = viewers.issue('laptop', 'MacBook Air', KEY, 2000);
    expect(viewers.verify('laptop', first, KEY)).toBe(false);
    expect(viewers.verify('laptop', second, KEY)).toBe(true);
    viewers.issue('pc', 'Gaming PC', OTHER_KEY, 3000);
    expect(viewers.list()).toEqual([
      { deviceId: 'pc', grantedAt: 3000, name: 'Gaming PC' },
      { deviceId: 'laptop', grantedAt: 2000, name: 'MacBook Air' },
    ]);

    expect(viewers.revoke('laptop')).toBe(true);
    expect(viewers.revoke('laptop')).toBe(false);
    expect(viewers.verify('laptop', second, KEY)).toBe(false);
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
    backend.value = { ...backend.value, broken: `2:${Buffer.from('garbage').toString('base64')}` };
    expect(credentials.all()).toEqual({ air: 'secret-1', mini: 'secret-2' });
  });

  it('forgets credentials saved before they were bound to a key', () => {
    const backend = memory<string>();
    backend.value = { mac: Buffer.from('enc:old-secret').toString('base64') };
    const credentials = new ViewerCredentials(backend, codec());
    expect(credentials.get('mac')).toBeUndefined();
    expect(credentials.all()).toEqual({});
    expect(backend.value).toEqual({});
  });

  it('drops a credential that no longer decrypts', () => {
    const backend = memory<string>();
    backend.value = { mac: `2:${Buffer.from('garbage').toString('base64')}` };
    const credentials = new ViewerCredentials(backend, codec());
    expect(credentials.get('mac')).toBeUndefined();
    expect(backend.value).toEqual({});
  });
});
