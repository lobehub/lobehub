import { ArtboardApiName } from '@lobechat/builtin-tool-artboard';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { takeWorkIntent } from '@/utils/clientWorkIntentStash';

const { onArtboardToolResult, runAgentTool } = vi.hoisted(() => ({
  onArtboardToolResult: vi.fn(),
  runAgentTool: vi.fn(),
}));
vi.mock('@/features/Artboard/data/onArtboardToolResult', () => ({ onArtboardToolResult }));
vi.mock('@/services/artboard', () => ({ artboardService: { runAgentTool } }));

const { artboardExecutor } = await import('./artboard');

const intent = {
  action: 'register' as const,
  artboard: {
    artboardId: 'art_1',
    changeType: 'created' as const,
    description: null,
    projectId: null,
    title: '头像风格',
    toolName: 'createArtboard',
  },
  type: 'artboard' as const,
};

beforeEach(() => {
  runAgentTool.mockReset();
});

describe('artboardExecutor', () => {
  it('hands every artboard tool_end to the board refresh', async () => {
    const result = { state: { artboardId: 'art_1' }, success: true };

    await artboardExecutor.onAfterCall({
      apiName: 'updateArtboard',
      identifier: 'builtin-artboard',
      params: {},
      result,
    });

    expect(onArtboardToolResult).toHaveBeenCalledWith({ apiName: 'updateArtboard', result });
  });

  it('runs every artboard API on the server', async () => {
    runAgentTool.mockResolvedValue({ output: { content: 'ok', success: true } });

    for (const api of Object.values(ArtboardApiName)) {
      await artboardExecutor.invoke(api, { id: 'art_1' }, { topicId: 'tpc_1' } as any);
      expect(runAgentTool).toHaveBeenLastCalledWith(
        api,
        { id: 'art_1' },
        expect.objectContaining({ topicId: 'tpc_1' }),
      );
    }
  });

  it('stashes the Work intent so the reply shows the board card', async () => {
    runAgentTool.mockResolvedValue({
      intent,
      output: { content: 'Created', state: { artboardId: 'art_1' }, success: true },
    });

    const result = await artboardExecutor.invoke(ArtboardApiName.createArtboard, { title: 'x' }, {
      toolCallId: 'call_1',
      topicId: 'tpc_1',
    } as any);

    expect(result).toEqual({ content: 'Created', state: { artboardId: 'art_1' }, success: true });
    expect(takeWorkIntent('call_1')).toEqual(intent);
  });

  it('turns a refused edit and a lost connection into failed results', async () => {
    runAgentTool.mockResolvedValueOnce({ output: { content: 'Stale revision.', success: false } });
    runAgentTool.mockRejectedValueOnce(new Error('offline'));

    const edit = () => artboardExecutor.invoke(ArtboardApiName.updateArtboard, {}, {} as any);

    expect(await edit()).toMatchObject({ content: 'Stale revision.', success: false });
    expect(await edit()).toMatchObject({
      content: 'Failed to run updateArtboard: offline',
      success: false,
    });
  });
});
