// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildArtboardContextPrompt, canReachArtboardTool } from './artboardContext';

const mocks = vi.hoisted(() => ({ checkNotices: vi.fn(), unreadCommentNotices: vi.fn() }));

vi.mock('@/server/services/artboard', () => ({
  ArtboardService: vi.fn().mockImplementation(function () {
    return mocks;
  }),
}));

const deps = { db: {} as never, userId: 'user-1' };

describe('canReachArtboardTool', () => {
  it('counts a tool an earlier turn activated, which is not enabled at the start of the next', () => {
    expect(
      canReachArtboardTool({
        enabledToolIds: ['lobe-activator'],
        manifestMap: { 'builtin-artboard': {} },
        visitor: false,
      }),
    ).toBe(true);
  });

  it('does not count a tool the run cannot activate, as on a model without function calling', () => {
    expect(
      canReachArtboardTool({
        enabledToolIds: [],
        manifestMap: { 'builtin-artboard': {}, 'lobe-activator': {} },
        visitor: false,
      }),
    ).toBe(false);
  });

  it('counts an enabled tool, and not one a shared Agent’s visitor only might discover', () => {
    expect(
      canReachArtboardTool({
        enabledToolIds: ['builtin-artboard'],
        manifestMap: {},
        visitor: true,
      }),
    ).toBe(true);
    expect(
      canReachArtboardTool({
        enabledToolIds: [],
        manifestMap: { 'builtin-artboard': {} },
        visitor: true,
      }),
    ).toBe(false);
    expect(
      canReachArtboardTool({ enabledToolIds: undefined, manifestMap: {}, visitor: false }),
    ).toBe(false);
  });
});

describe('buildArtboardContextPrompt', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkNotices.mockResolvedValue([]);
    mocks.unreadCommentNotices.mockResolvedValue([]);
  });

  it('names each artboard of the conversation with unread threads and how to read them', async () => {
    mocks.unreadCommentNotices.mockResolvedValue([
      { id: 'art_1', threads: 3, title: '导出话题' },
      { id: 'art_2', threads: 1, title: '设置页' },
    ]);

    const prompt = await buildArtboardContextPrompt(deps, 'tpc-1');

    expect(mocks.unreadCommentNotices).toHaveBeenCalledWith('tpc-1');
    expect(prompt).toContain('<artboard_comments>');
    expect(prompt).toContain('art_1 "导出话题": 3 unread comment threads');
    expect(prompt).toContain('art_2 "设置页": 1 unread comment thread');
    expect(prompt).toContain('listArtboardComments');
    expect(prompt).not.toContain('<artboard_check>');
  });

  it('tells the agent what an earlier turn left that keeps an artboard from being finalized', async () => {
    mocks.checkNotices.mockResolvedValue([
      {
        errors: [
          '- error: journey board brd-2 "设置" has no acceptance check: set its expected result',
        ],
        id: 'art_1',
        title: '导出话题',
      },
    ]);

    const prompt = await buildArtboardContextPrompt(deps, 'tpc-1');

    expect(mocks.checkNotices).toHaveBeenCalledWith('tpc-1');
    expect(prompt).toContain('<artboard_check>');
    expect(prompt).toContain('- art_1 "导出话题":');
    expect(prompt).toContain('  - error: journey board brd-2 "设置" has no acceptance check');
    expect(prompt).toContain('checkArtboard');
    expect(prompt).not.toContain('<artboard_comments>');
  });

  it('keeps the comments when the check cannot be read', async () => {
    mocks.unreadCommentNotices.mockResolvedValue([{ id: 'art_1', threads: 1, title: '导出话题' }]);
    mocks.checkNotices.mockRejectedValue(new Error('db down'));

    const prompt = await buildArtboardContextPrompt(deps, 'tpc-1');
    expect(prompt).toContain('<artboard_comments>');
    expect(prompt).not.toContain('<artboard_check>');
  });

  it('adds nothing when nothing waits, without a conversation, or when the reads fail', async () => {
    expect(await buildArtboardContextPrompt(deps, 'tpc-1')).toBeUndefined();
    expect(await buildArtboardContextPrompt(deps, undefined)).toBeUndefined();

    mocks.unreadCommentNotices.mockRejectedValue(new Error('db down'));
    mocks.checkNotices.mockRejectedValue(new Error('db down'));
    expect(await buildArtboardContextPrompt(deps, 'tpc-1')).toBeUndefined();
  });
});
