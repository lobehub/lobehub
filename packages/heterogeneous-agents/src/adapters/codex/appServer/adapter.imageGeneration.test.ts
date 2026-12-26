import { describe, expect, it } from 'vitest';

import { CodexAppServerAdapter } from './adapter';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const JPEG_BASE64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8U';

const imageItem = (extra: Record<string, unknown>) => ({
  item: {
    failure: null,
    id: 'ig-1',
    result: '',
    revisedPrompt: null,
    status: 'generating',
    type: 'imageGeneration',
    ...extra,
  },
  threadId: 'thread-1',
  turnId: 'turn-1',
});

const startTurn = () => {
  const adapter = new CodexAppServerAdapter({ sessionId: 'thread-1' });
  adapter.adapt('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
  return adapter;
};

describe('CodexAppServerAdapter imageGeneration', () => {
  it('shows a generated image as an image_output tool carrying the image', () => {
    const adapter = startTurn();
    const started = adapter.adapt('item/started', imageItem({}));
    const tools = started.find(({ type }) => type === 'stream_chunk')?.data.toolsCalling;
    expect(tools).toEqual([
      {
        apiName: 'image_output',
        arguments: '{}',
        id: 'ig-1',
        identifier: 'codex',
        type: 'default',
      },
    ]);
    expect(started.at(-1)).toMatchObject({ data: { toolCallId: 'ig-1' }, type: 'tool_start' });

    const completed = adapter.adapt(
      'item/completed',
      imageItem({
        result: PNG_BASE64,
        revisedPrompt: 'Frieren in a forest',
        savedPath: '/Users/me/.codex/generated_images/t/ig-1.png',
        status: 'completed',
      }),
    );
    expect(completed.map(({ type }) => type)).toEqual(['tool_result', 'tool_end']);
    expect(completed[0].data).toEqual({
      content: '[Image: image/png]',
      isError: false,
      pluginState: {
        images: [{ data: PNG_BASE64, mediaType: 'image/png', name: 'codex-generated-image' }],
        revisedPrompt: 'Frieren in a forest',
      },
      toolCallId: 'ig-1',
    });
    expect(completed[1].data).toMatchObject({
      isSuccess: true,
      payload: { toolCalling: { apiName: 'image_output', arguments: '{}' } },
      toolCallId: 'ig-1',
    });
  });

  it('opens the tool late when only the completed item arrives', () => {
    const adapter = startTurn();
    const events = adapter.adapt(
      'item/completed',
      imageItem({ result: JPEG_BASE64, status: 'completed' }),
    );
    expect(events.map(({ type }) => type)).toEqual([
      'stream_chunk',
      'tool_start',
      'tool_result',
      'tool_end',
    ]);
    expect(JSON.stringify(events[0].data)).not.toContain(JPEG_BASE64);
    expect(events[2].data.pluginState.images).toEqual([
      { data: JPEG_BASE64, mediaType: 'image/jpeg', name: 'codex-generated-image' },
    ]);
  });

  it('reports a failed generation without an image', () => {
    const adapter = startTurn();
    adapter.adapt('item/started', imageItem({}));
    const [result, end] = adapter.adapt(
      'item/completed',
      imageItem({
        failure: { limitId: 'images', resetsAt: 1_797_300_000, type: 'usageLimitExceeded' },
        status: 'failed',
      }),
    );
    expect(result.data).toMatchObject({
      content: 'Image generation failed: usage limit exceeded. Resets at 2026-12-15T02:00:00.000Z.',
      isError: true,
      toolCallId: 'ig-1',
    });
    expect(result.data.pluginState.images).toBeUndefined();
    expect(end.data).toMatchObject({ isSuccess: false, toolCallId: 'ig-1' });
  });

  it('keeps a failure reason it does not know generic', () => {
    const adapter = startTurn();
    adapter.adapt('item/started', imageItem({}));
    const [result] = adapter.adapt(
      'item/completed',
      imageItem({ failure: { type: 'contentPolicy' }, status: 'failed' }),
    );
    expect(result.data).toMatchObject({ content: 'Image generation failed.', isError: true });
  });
});
