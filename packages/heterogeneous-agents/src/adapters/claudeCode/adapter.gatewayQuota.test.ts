import { describe, expect, it } from 'vitest';

import { ClaudeCodeAdapter } from './adapter';

describe('ClaudeCodeAdapter gateway quota rejections', () => {
  it('reads the window and its reset from a gateway sentence when no structured event came', () => {
    const adapter = new ClaudeCodeAdapter();
    const rawError =
      "API Error: Request rejected (429) · You've hit your 5-hour limit · resets 2026-12-21T07:23:20.000Z. " +
      "Your coding plan's Claude Code 5-hour allowance is used up.";

    adapter.adapt({ subtype: 'init', type: 'system' });
    const events = adapter.adapt({
      api_error_status: 429,
      is_error: true,
      result: rawError,
      type: 'result',
    });

    expect(events.at(-1)!.data).toMatchObject({
      code: 'rate_limit',
      rateLimitInfo: {
        rateLimitType: 'five_hour',
        resetsAt: Date.parse('2026-12-21T07:23:20.000Z') / 1000,
        status: 'rejected',
      },
    });
  });

  it('leaves a wall-clock reset to the structured event it would come with', () => {
    const adapter = new ClaudeCodeAdapter();
    adapter.adapt({ subtype: 'init', type: 'system' });
    const events = adapter.adapt({
      api_error_status: 429,
      is_error: true,
      result: "You've hit your weekly limit · resets Jul 3 at 1pm (Asia/Shanghai)",
      type: 'result',
    });

    expect(events.at(-1)!.data).toMatchObject({ code: 'rate_limit' });
    expect((events.at(-1)!.data as { rateLimitInfo?: unknown }).rateLimitInfo).toBeUndefined();
  });
});
