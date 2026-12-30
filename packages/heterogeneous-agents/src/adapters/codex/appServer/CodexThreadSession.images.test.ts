import { describe, expect, it, vi } from 'vitest';

import { createClientHarness, createSession, turn } from './testUtils';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('CodexThreadSession generated images', () => {
  it('uploads a generated image before the event leaves the session', async () => {
    const harness = createClientHarness({ autoComplete: false });
    const uploadImage = vi
      .fn()
      .mockResolvedValue({ fileId: 'file-1', url: 'https://cdn.example/ig-1.png' });
    const { events, run, session } = createSession(harness, { uploadImage });
    const running = run('op-1', 'Draw Frieren');
    await vi.waitFor(() =>
      expect(harness.requests.some((r) => r.method === 'turn/start')).toBe(true),
    );

    const item = {
      failure: null,
      id: 'ig-1',
      result: PNG_BASE64,
      revisedPrompt: 'Frieren',
      status: 'completed',
      type: 'imageGeneration',
    };
    await harness.notify('turn/started', {
      threadId: 'thread-1',
      turn: turn('turn-1', 'inProgress'),
    });
    await harness.notify('item/completed', { item, threadId: 'thread-1', turnId: 'turn-1' });
    await harness.notify('turn/completed', {
      threadId: 'thread-1',
      turn: turn('turn-1', 'completed'),
    });
    await running;
    session.close();

    expect(uploadImage).toHaveBeenCalledWith({
      data: PNG_BASE64,
      height: 1,
      mediaType: 'image/png',
      name: 'codex-generated-image',
      width: 1,
    });
    const result = events.find(({ type }) => type === 'tool_result');
    expect(result.data.pluginState.images).toEqual([
      {
        fileId: 'file-1',
        height: 1,
        mediaType: 'image/png',
        url: 'https://cdn.example/ig-1.png',
        width: 1,
      },
    ]);
    expect(result.data.content).toBe('![image/png](https://cdn.example/ig-1.png)');
    expect(JSON.stringify(events)).not.toContain(PNG_BASE64);
  });
});
