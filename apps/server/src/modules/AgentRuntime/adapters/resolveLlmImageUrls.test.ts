/**
 * @vitest-environment node
 */
import type { LobeChatDatabase } from '@lobechat/database';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { extractFileProxyId, resolveLlmImageUrls } from './resolveLlmImageUrls';

const { getFullFileUrlMock, resolveEnterpriseContentScopesMock } = vi.hoisted(() => ({
  getFullFileUrlMock: vi.fn(),
  resolveEnterpriseContentScopesMock: vi.fn(),
}));

vi.mock('@/envs/app', () => ({
  appEnv: {
    APP_URL: 'https://app.lobehub.com',
  },
}));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return {
      getFullFileUrl: getFullFileUrlMock,
    };
  }),
}));

vi.mock('@/server/services/enterpriseKnowledge/contentAccess', () => ({
  resolveEnterpriseContentScopes: resolveEnterpriseContentScopesMock,
}));

const fakeDB = {} as LobeChatDatabase;

describe('extractFileProxyId', () => {
  it('extracts file id for same-origin /f/:id URLs', () => {
    expect(extractFileProxyId('https://app.lobehub.com/f/file_abc123')).toBe('file_abc123');
  });

  it('ignores external hosts, share paths, query strings, and data URIs', () => {
    expect(extractFileProxyId('https://evil.example.com/f/file_abc123')).toBeUndefined();
    expect(extractFileProxyId('https://app.lobehub.com/f/share/share_1')).toBeUndefined();
    expect(extractFileProxyId('https://app.lobehub.com/f/file_abc123?download=1')).toBeUndefined();
    expect(extractFileProxyId('data:image/png;base64,AAAA')).toBeUndefined();
    expect(extractFileProxyId('https://cdn.example.com/image.png')).toBeUndefined();
  });
});

describe('resolveLlmImageUrls', () => {
  beforeEach(() => {
    getFullFileUrlMock.mockReset();
    resolveEnterpriseContentScopesMock.mockReset();
    resolveEnterpriseContentScopesMock.mockResolvedValue(new Map());
  });

  it('rewrites same-origin /f/:id image_url parts to direct storage URLs while keeping <files_info> text byte-stable', async () => {
    const proxyUrl = 'https://app.lobehub.com/f/file_9WjhgXmzLWf2';
    const directUrl = 'https://r2.example.com/assets/499094/image.png?X-Amz-Signature=deadbeef';
    getFullFileUrlMock.mockResolvedValue(directUrl);

    const filesInfoText = `<files_info><images><image ref="m1.image_1" name="image.png" url="${proxyUrl}"></image></images></files_info>`;
    const messages = [
      {
        content: [
          { text: filesInfoText, type: 'text' },
          { image_url: { detail: 'auto', url: proxyUrl }, type: 'image_url' },
        ],
        role: 'user',
      },
    ];

    const result = await resolveLlmImageUrls(messages, { serverDB: fakeDB, userId: 'user_1' });

    expect(getFullFileUrlMock).toHaveBeenCalledTimes(1);
    expect(getFullFileUrlMock).toHaveBeenCalledWith(proxyUrl);
    expect(result[0].content).toEqual([
      { text: filesInfoText, type: 'text' },
      { image_url: { detail: 'auto', url: directUrl }, type: 'image_url' },
    ]);
  });

  it('deduplicates repeated /f/:id URLs across messages', async () => {
    const proxyUrl = 'https://app.lobehub.com/f/file_dup';
    const directUrl = 'https://r2.example.com/assets/dup.png?X-Amz-Signature=123';
    getFullFileUrlMock.mockResolvedValue(directUrl);

    const messages = [
      { content: [{ image_url: { url: proxyUrl }, type: 'image_url' }], role: 'user' },
      { content: [{ image_url: { url: proxyUrl }, type: 'image_url' }], role: 'user' },
    ];

    const result = await resolveLlmImageUrls(messages, { serverDB: fakeDB, userId: 'user_1' });

    expect(getFullFileUrlMock).toHaveBeenCalledTimes(1);
    expect((result[0].content as any)[0].image_url.url).toBe(directUrl);
    expect((result[1].content as any)[0].image_url.url).toBe(directUrl);
  });

  it('returns the original messages unchanged when no proxy image_url exists or deps are missing', async () => {
    const messages = [
      { content: 'plain text', role: 'user' },
      {
        content: [{ image_url: { url: 'https://cdn.example.com/photo.png' }, type: 'image_url' }],
        role: 'user',
      },
    ];

    const res1 = await resolveLlmImageUrls(messages, { serverDB: fakeDB, userId: 'user_1' });
    const res2 = await resolveLlmImageUrls(messages, { serverDB: undefined, userId: undefined });

    expect(res1).toBe(messages);
    expect(res2).toBe(messages);
    expect(getFullFileUrlMock).not.toHaveBeenCalled();
  });

  it('falls back to the original proxy URL when getFullFileUrl fails or returns empty', async () => {
    const proxyUrl = 'https://app.lobehub.com/f/file_missing';
    getFullFileUrlMock.mockRejectedValue(new Error('Key not found from url'));

    const messages = [
      { content: [{ image_url: { url: proxyUrl }, type: 'image_url' }], role: 'user' },
    ];

    const result = await resolveLlmImageUrls(messages, { serverDB: fakeDB, userId: 'user_1' });

    expect(result).toBe(messages);
    expect((result[0].content as any)[0].image_url.url).toBe(proxyUrl);
  });

  it('does not unwrap revoked enterprise files while still unwrapping other valid images in the turn', async () => {
    const revokedUrl = 'https://app.lobehub.com/f/file_ent_revoked';
    const okUrl = 'https://app.lobehub.com/f/file_ok';
    const okDirectUrl = 'https://r2.example.com/assets/ok.png?X-Amz-Signature=ok';

    resolveEnterpriseContentScopesMock.mockImplementation(async (_ctx, ids: string[]) => {
      if (ids.includes('file_ent_revoked')) throw new Error('forbidden');
      return new Map();
    });
    getFullFileUrlMock.mockResolvedValue(okDirectUrl);

    const messages = [
      {
        content: [
          { image_url: { url: revokedUrl }, type: 'image_url' },
          { image_url: { url: okUrl }, type: 'image_url' },
        ],
        role: 'user',
      },
    ];

    const result = await resolveLlmImageUrls(messages, { serverDB: fakeDB, userId: 'user_1' });

    expect(getFullFileUrlMock).toHaveBeenCalledTimes(1);
    expect(getFullFileUrlMock).toHaveBeenCalledWith(okUrl);
    expect((result[0].content as any)[0].image_url.url).toBe(revokedUrl);
    expect((result[0].content as any)[1].image_url.url).toBe(okDirectUrl);
  });

  it('skips unwrapping enterprise-governed files in workspace or share-visitor contexts', async () => {
    const entUrl = 'https://app.lobehub.com/f/file_ent_managed';
    resolveEnterpriseContentScopesMock.mockResolvedValue(
      new Map([['file_ent_managed', 'enterprise_kb_1']]),
    );

    const messages = [
      { content: [{ image_url: { url: entUrl }, type: 'image_url' }], role: 'user' },
    ];

    const wsResult = await resolveLlmImageUrls(messages, {
      serverDB: fakeDB,
      userId: 'user_1',
      workspaceId: 'ws_1',
    });
    const shareResult = await resolveLlmImageUrls(messages, {
      isShareVisitor: true,
      serverDB: fakeDB,
      userId: 'user_1',
    });

    expect(wsResult).toBe(messages);
    expect(shareResult).toBe(messages);
    expect(getFullFileUrlMock).not.toHaveBeenCalled();
  });
});
