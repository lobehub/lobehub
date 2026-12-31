import { registerBuiltinPortals } from '@lobechat/builtin-tools/portals';
import type { ChatToolPayloadWithResult } from '@lobechat/types';
import { beforeAll, describe, expect, it } from 'vitest';

import type { RenderableAssistantContentBlock } from './components/types';
import { findLiveViewCall, resolveLiveView } from './liveView';

const tool = (id: string, more: Partial<ChatToolPayloadWithResult> = {}) =>
  ({
    apiName: 'draw',
    arguments: '{"name":"a',
    id,
    identifier: 'test-drawing',
    type: 'builtin',
    ...more,
  }) as ChatToolPayloadWithResult;

const block = (id: string, tools: ChatToolPayloadWithResult[]) =>
  ({ content: '', id, tools }) as RenderableAssistantContentBlock;

describe('live view', () => {
  beforeAll(() => {
    registerBuiltinPortals({
      liveViews: {
        'test-drawing': ({ apiName, arguments: args, state }) => {
          if (state?.fileId) return { fileId: state.fileId, type: 'file' };
          return apiName === 'draw' && args.name ? { type: 'portal' } : undefined;
        },
      },
    });
  });

  it('reads arguments that are still being written, and the result once there is one', () => {
    expect(resolveLiveView(tool('1'))).toEqual({ type: 'portal' });
    expect(resolveLiveView(tool('1', { arguments: '{' }))).toBeUndefined();
    expect(
      resolveLiveView(tool('1', { result: { content: '', id: 'r', state: { fileId: 'file_1' } } })),
    ).toEqual({ fileId: 'file_1', type: 'file' });
  });

  it('has nothing to show for other tools and for failed calls', () => {
    expect(resolveLiveView(tool('1', { identifier: 'other' }))).toBeUndefined();
    expect(
      resolveLiveView(tool('1', { result: { content: '', error: { message: 'x' }, id: 'r' } })),
    ).toBeUndefined();
  });

  it('takes the latest call with the message that made it', () => {
    const found = findLiveViewCall([
      block('m1', [tool('1'), tool('2')]),
      block('m2', [tool('3', { apiName: 'read' })]),
    ]);
    expect(found).toMatchObject({ messageId: 'm1', tool: { id: '2' } });
  });
});
