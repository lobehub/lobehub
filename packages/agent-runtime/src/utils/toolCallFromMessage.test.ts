import { describe, expect, it } from 'vitest';

import { toolCallFromMessage } from './toolCallFromMessage';

const plugin = {
  apiName: 'write',
  arguments: '{"path":"a"}',
  identifier: 'fs',
  type: 'builtin' as const,
};

describe('toolCallFromMessage', () => {
  it('takes the call id from the message, where the stored row keeps it', () => {
    expect(toolCallFromMessage({ plugin, tool_call_id: 'call-a' })).toEqual({
      ...plugin,
      id: 'call-a',
    });
  });

  it('drops the row state a legacy plugin carries', () => {
    expect(
      toolCallFromMessage({
        plugin: { ...plugin, intervention: { status: 'pending' } },
        tool_call_id: 'call-a',
      }),
    ).toEqual({ ...plugin, id: 'call-a' });
  });

  it('gives no call when it cannot be identified', () => {
    expect(toolCallFromMessage({ plugin })).toBeUndefined();
    expect(toolCallFromMessage({ tool_call_id: 'call-a' })).toBeUndefined();
  });
});
