/**
 * @vitest-environment node
 */
import type { LobeChatDatabase } from '@lobechat/database';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { extractFileProxyId, resolveLlmMediaUrls } from './resolveLlmMediaUrls';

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

describe('resolveLlmMediaUrls', () => {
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

    const result = await resolveLlmMediaUrls(messages, { serverDB: fakeDB, userId: 'user_1' });

    expect(getFullFileUrlMock).toHaveBeenCalledTimes(1);
    expect(getFullFileUrlMock).toHaveBeenCalledWith(proxyUrl);
    expect(result[0].content).toEqual([
      { text: filesInfoText, type: 'text' },
      { image_url: { detail: 'auto', url: directUrl }, type: 'image_url' },
    ]);
  });

  it('rewrites same-origin /f/:id video_url and audio_url parts while keeping their other fields', async () => {
    const videoProxyUrl = 'https://app.lobehub.com/f/file_video';
    const audioProxyUrl = 'https://app.lobehub.com/f/file_audio';
    const videoDirectUrl = 'https://r2.example.com/assets/clip.mp4?X-Amz-Signature=v';
    const audioDirectUrl = 'https://r2.example.com/assets/voice.mp3?X-Amz-Signature=a';
    getFullFileUrlMock.mockImplementation(async (url: string) =>
      url === videoProxyUrl ? videoDirectUrl : audioDirectUrl,
    );

    const filesInfoText = `<files_info><videos><video url="${videoProxyUrl}"></video></videos></files_info>`;
    const messages = [
      {
        content: [
          { text: filesInfoText, type: 'text' },
          { type: 'video_url', video_url: { url: videoProxyUrl } },
          {
            audio_url: { durationMs: 1200, mimeType: 'audio/mpeg', url: audioProxyUrl },
            type: 'audio_url',
          },
        ],
        role: 'user',
      },
    ];

    const result = await resolveLlmMediaUrls(messages, { serverDB: fakeDB, userId: 'user_1' });

    expect(resolveEnterpriseContentScopesMock).toHaveBeenCalledWith(
      { serverDB: fakeDB, userId: 'user_1' },
      ['file_video', 'file_audio'],
    );
    expect(result[0].content).toEqual([
      { text: filesInfoText, type: 'text' },
      { type: 'video_url', video_url: { url: videoDirectUrl } },
      {
        audio_url: { durationMs: 1200, mimeType: 'audio/mpeg', url: audioDirectUrl },
        type: 'audio_url',
      },
    ]);
  });

  it('never unwraps enterprise-governed video or audio files', async () => {
    const videoUrl = 'https://app.lobehub.com/f/file_ent_video';
    const audioUrl = 'https://app.lobehub.com/f/file_ent_audio';
    resolveEnterpriseContentScopesMock.mockResolvedValue(
      new Map([
        ['file_ent_video', 'enterprise_kb_1'],
        ['file_ent_audio', 'enterprise_kb_1'],
      ]),
    );

    const messages = [
      {
        content: [
          { type: 'video_url', video_url: { url: videoUrl } },
          { audio_url: { url: audioUrl }, type: 'audio_url' },
        ],
        role: 'user',
      },
    ];

    const result = await resolveLlmMediaUrls(messages, { serverDB: fakeDB, userId: 'user_1' });

    expect(result).toBe(messages);
    expect(getFullFileUrlMock).not.toHaveBeenCalled();
  });

  it('deduplicates repeated /f/:id URLs across messages', async () => {
    const proxyUrl = 'https://app.lobehub.com/f/file_dup';
    const directUrl = 'https://r2.example.com/assets/dup.png?X-Amz-Signature=123';
    getFullFileUrlMock.mockResolvedValue(directUrl);

    const messages = [
      { content: [{ image_url: { url: proxyUrl }, type: 'image_url' }], role: 'user' },
      { content: [{ image_url: { url: proxyUrl }, type: 'image_url' }], role: 'user' },
    ];

    const result = await resolveLlmMediaUrls(messages, { serverDB: fakeDB, userId: 'user_1' });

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

    const res1 = await resolveLlmMediaUrls(messages, { serverDB: fakeDB, userId: 'user_1' });
    const res2 = await resolveLlmMediaUrls(messages, { serverDB: undefined, userId: undefined });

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

    const result = await resolveLlmMediaUrls(messages, { serverDB: fakeDB, userId: 'user_1' });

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

    const result = await resolveLlmMediaUrls(messages, { serverDB: fakeDB, userId: 'user_1' });

    expect(getFullFileUrlMock).toHaveBeenCalledTimes(1);
    expect(getFullFileUrlMock).toHaveBeenCalledWith(okUrl);
    expect((result[0].content as any)[0].image_url.url).toBe(revokedUrl);
    expect((result[0].content as any)[1].image_url.url).toBe(okDirectUrl);
  });

  it('batches enterprise-scope lookups across distinct /f/:id images into a single call', async () => {
    const proxyUrl1 = 'https://app.lobehub.com/f/file_1';
    const proxyUrl2 = 'https://app.lobehub.com/f/file_2';
    getFullFileUrlMock.mockImplementation(async (url: string) =>
      url === proxyUrl1
        ? 'https://r2.example.com/assets/1.png'
        : 'https://r2.example.com/assets/2.png',
    );

    const messages = [
      {
        content: [
          { image_url: { url: proxyUrl1 }, type: 'image_url' },
          { image_url: { url: proxyUrl2 }, type: 'image_url' },
        ],
        role: 'user',
      },
    ];

    const result = await resolveLlmMediaUrls(messages, { serverDB: fakeDB, userId: 'user_1' });

    expect(resolveEnterpriseContentScopesMock).toHaveBeenCalledTimes(1);
    expect(resolveEnterpriseContentScopesMock).toHaveBeenCalledWith(
      { serverDB: fakeDB, userId: 'user_1' },
      ['file_1', 'file_2'],
    );
    expect((result[0].content as any)[0].image_url.url).toBe('https://r2.example.com/assets/1.png');
    expect((result[0].content as any)[1].image_url.url).toBe('https://r2.example.com/assets/2.png');
  });

  it('never unwraps enterprise-governed files into unauthenticated direct URLs', async () => {
    const entUrl = 'https://app.lobehub.com/f/file_ent_managed';
    resolveEnterpriseContentScopesMock.mockResolvedValue(
      new Map([['file_ent_managed', 'enterprise_kb_1']]),
    );

    const messages = [
      { content: [{ image_url: { url: entUrl }, type: 'image_url' }], role: 'user' },
    ];

    const result = await resolveLlmMediaUrls(messages, {
      serverDB: fakeDB,
      userId: 'user_1',
    });

    expect(result).toBe(messages);
    expect(getFullFileUrlMock).not.toHaveBeenCalled();
  });
});
