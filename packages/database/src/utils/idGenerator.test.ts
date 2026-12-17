import { describe, expect, it, vi } from 'vitest';

import { files } from '../schemas/file';
import { fileShares } from '../schemas/fileShare';
import { goalShares } from '../schemas/goalShare';
import { topicShares } from '../schemas/topic';
import { createSecureNanoId, generateShareToken, idGenerator } from './idGenerator';

describe('idGenerator', () => {
  it('should generate an ID with the correct prefix and length', () => {
    const messageId = idGenerator('messages');
    expect(messageId).toMatch(/^msg_[\dA-Za-z]{12}$/);

    const pluginId = idGenerator('plugins');
    expect(pluginId).toMatch(/^plg_[\dA-Za-z]{12}$/);

    const sessionGroupId = idGenerator('sessionGroups');
    expect(sessionGroupId).toMatch(/^sg_[\dA-Za-z]{12}$/);

    const sessionId = idGenerator('sessions');
    expect(sessionId).toMatch(/^ssn_[\dA-Za-z]{12}$/);

    const topicId = idGenerator('topics');
    expect(topicId).toMatch(/^tpc_[\dA-Za-z]{12}$/);

    const userId = idGenerator('user');
    expect(userId).toMatch(/^user_[\dA-Za-z]{12}$/);

    expect(idGenerator('channels')).toMatch(/^chn_[\dA-Za-z]{12}$/);
    expect(idGenerator('channelThreads')).toMatch(/^cht_[\dA-Za-z]{12}$/);
  });

  it('should generate an ID with custom size', () => {
    expect(idGenerator('messages', 16)).toMatch(/^msg_[\dA-Za-z]{16}$/);
  });

  it('should keep non-secret namespaces on the 12-char default', () => {
    const spy = vi.spyOn(crypto, 'getRandomValues');

    expect(idGenerator('documents')).toMatch(/^docs_[\dA-Za-z]{12}$/);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('should throw an error for invalid namespace', () => {
    expect(() => idGenerator('invalid' as any)).toThrowError(
      'Invalid namespace: invalid, please check your code.',
    );
  });
});

// File ids are the access secret of the public `/f/:id` proxy.
describe('file ids', () => {
  it('should be `file_` + 24 alphanumeric chars (~143 bits)', () => {
    expect(idGenerator('files')).toMatch(/^file_[\dA-Za-z]{24}$/);
  });

  it('should draw from the platform CSPRNG', () => {
    const spy = vi.spyOn(crypto, 'getRandomValues');

    idGenerator('files');

    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('should not go below the secure minimum length', () => {
    expect(idGenerator('files', 12)).toMatch(/^file_[\dA-Za-z]{24}$/);
    expect(idGenerator('files', 32)).toMatch(/^file_[\dA-Za-z]{32}$/);
  });

  it('should back the files.id default', () => {
    expect(files.id.defaultFn!()).toMatch(/^file_[\dA-Za-z]{24}$/);
  });

  it('should not collide across many generations', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => idGenerator('files')));
    expect(ids.size).toBe(1000);
  });
});

describe('createSecureNanoId', () => {
  it('should only emit alphabet chars and the requested length', () => {
    for (const size of [1, 8, 24, 64]) {
      expect(createSecureNanoId(size)()).toMatch(new RegExp(`^[\\dA-Za-z]{${size}}$`));
    }
  });

  it('should reject biased bytes (>= 248) instead of wrapping them', () => {
    // 248..255 would map onto the first 8 chars under a plain `% 62`; drop them.
    let call = 0;
    const spy = vi
      .spyOn(crypto, 'getRandomValues')
      .mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
        const bytes = array as unknown as Uint8Array;
        bytes.fill(call++ === 0 ? 255 : 61);
        return array;
      });

    expect(createSecureNanoId(4)()).toBe('ZZZZ');
    expect(call).toBe(2);
    spy.mockRestore();
  });

  it('should spread evenly across the alphabet', () => {
    const counts = new Map<string, number>();
    for (const char of createSecureNanoId(62_000)()) counts.set(char, (counts.get(char) ?? 0) + 1);

    expect(counts.size).toBe(62);
    for (const count of counts.values()) {
      // expected 1000 per char; 6σ ≈ 190
      expect(Math.abs(count - 1000)).toBeLessThan(200);
    }
  });
});

describe('generateShareToken', () => {
  it('should draw from the platform CSPRNG', () => {
    const spy = vi.spyOn(crypto, 'getRandomValues');

    generateShareToken();

    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('should carry at least 128 bits of entropy in a URL-safe alphabet', () => {
    const token = generateShareToken();

    expect(token).toMatch(/^[\w-]{22}$/);
    expect(Buffer.from(token, 'base64url')).toHaveLength(16);
  });

  it('should not collide across many generations', () => {
    const tokens = new Set(Array.from({ length: 1000 }, () => generateShareToken()));
    expect(tokens.size).toBe(1000);
  });

  it.each([
    ['topicShares', topicShares],
    ['fileShares', fileShares],
    ['goalShares', goalShares],
  ])('should back the %s id default', (_name, table) => {
    const token = table.id.defaultFn!() as string;

    expect(token).toMatch(/^[\w-]{22}$/);
    expect(Buffer.from(token, 'base64url')).toHaveLength(16);
  });
});
