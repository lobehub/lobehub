import { describe, expect, it } from 'vitest';

import { ClaudeCodeAdapter } from './adapter';

describe('ClaudeCodeAdapter terminal error visible_output_end', () => {
  it('emits visible_output_end on terminal error result in on-transport-close mode even with active background tasks', () => {
    const adapter = new ClaudeCodeAdapter({
      runtimeEndStrategy: 'on-transport-close',
      signalBackgroundTaskCompletion: true,
    });
    adapter.adapt({ subtype: 'init', type: 'system' });
    adapter.adapt({
      description: 'autoupload.sh',
      subtype: 'task_started',
      task_id: 'bg_1',
      task_type: 'local_bash',
      tool_use_id: 'toolu_bg_1',
      type: 'system',
    });
    adapter.adapt({
      rate_limit_info: {
        rateLimitType: 'five_hour',
        resetsAt: 1_798_822_800,
        status: 'rejected',
      },
      type: 'rate_limit_event',
    });
    const events = adapter.adapt({
      api_error: 'usage_limit_reached',
      is_error: true,
      result: "You've hit your 5-hour limit · resets 1am (Asia/Singapore)",
      terminal_reason: 'api_error',
      type: 'result',
    });

    expect(events.map((e) => e.type)).toEqual(['stream_end', 'visible_output_end', 'error']);
    expect(events[2].data).toMatchObject({
      agentType: 'claude-code',
      code: 'rate_limit',
      details: { kind: 'usage_limit' },
    });
  });

  it('still withholds visible_output_end on aborted result while a background task is active', () => {
    const adapter = new ClaudeCodeAdapter({
      runtimeEndStrategy: 'on-transport-close',
      signalBackgroundTaskCompletion: true,
    });
    adapter.adapt({ subtype: 'init', type: 'system' });
    adapter.adapt({
      description: 'autoupload.sh',
      subtype: 'task_started',
      task_id: 'bg_1',
      task_type: 'local_bash',
      tool_use_id: 'toolu_bg_1',
      type: 'system',
    });
    const events = adapter.adapt({
      is_error: true,
      result: '',
      terminal_reason: 'aborted_streaming',
      type: 'result',
    });

    expect(events.map((e) => e.type)).toEqual(['stream_end']);
  });
});
