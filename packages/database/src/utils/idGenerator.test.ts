import { webcrypto } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { files } from '../schemas/file';
import { fileShares } from '../schemas/fileShare';
import { goalShares } from '../schemas/goalShare';
import { topicShares } from '../schemas/topic';
import { generateShareToken, idGenerator } from './idGenerator';

afterEach(() => {
  vi.restoreAllMocks();
});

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
    const random = vi.spyOn(Math, 'random');

    expect(idGenerator('documents')).toMatch(/^docs_[\dA-Za-z]{12}$/);
    expect(random).toHaveBeenCalled();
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

  it('should never use Math.random for file ids', () => {
    const random = vi.spyOn(Math, 'random');

    idGenerator('files');
    expect(random).not.toHaveBeenCalled();
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, 24.5])(
    'should reject invalid file id length %s',
    (size) => {
      expect(() => idGenerator('files', size)).toThrow(RangeError);
    },
  );

  it('should draw from the CSPRNG beyond the Web Crypto single-call limit', () => {
    // A single ordinary id may reuse Nano ID's pool without refilling it.
    const getRandomValues = vi.spyOn(webcrypto, 'getRandomValues');
    const id = idGenerator('files', 65_537);

    expect(getRandomValues).toHaveBeenCalled();
    expect(id).toHaveLength('file_'.length + 65_537);
    expect(id).toMatch(/^file_[\dA-Za-z]+$/);
    expect(new Set(id.slice('file_'.length)).size).toBe(62);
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

describe('generateShareToken', () => {
  it('should draw from the platform CSPRNG', () => {
    const spy = vi.spyOn(crypto, 'getRandomValues');

    generateShareToken();

    expect(spy).toHaveBeenCalled();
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
