// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { operationTiming } from './operationTiming';
import { openFixture } from './traceArchive/fixture.testHelper';
import { loopTraceStores } from './traceArchive/storage';

vi.mock('./traceArchive/storage', async (original) => ({
  ...(await original<object>()),
  loopTraceStores: vi.fn(),
}));

const browser = {
  appliedMs: 111,
  paintMs: 71,
  requestMs: 5,
  responseMs: 61,
  terminalMs: 102,
  textMs: 90,
};
const page = { limit: 100, offset: 0 };
const open = (state?: string) => {
  const { operation, stores } = openFixture('conversation', state);
  vi.mocked(loopTraceStores).mockReturnValue(stores);
  return {
    operation: {
      ...operation,
      metadata: {
        loop: { claimedAtMs: 200, privateField: 'never-return', waitDurationMs: 4 },
        loopBrowserTiming: browser,
      },
      startedAt: new Date(100),
      status: 'done',
    },
    stores,
  };
};

beforeEach(() => {
  vi.stubEnv('ENABLE_AGENT_S3_TRACING', '1');
});

describe('the times of an operation', () => {
  it.each(['recording', 'finished'])('has those of its requests when %s', async (state) => {
    const timing = await operationTiming(open(state).operation, page);
    expect(timing).toMatchObject({
      acceptedAtMs: 100,
      browser,
      claimedAtMs: 200,
      engine: 'go-v1',
      waitMs: 4,
    });
    expect(timing.llmCalls[0]).toMatchObject({ iterationNo: 1, llmCallId: 'call-0' });
    expect(JSON.stringify(timing)).not.toContain('never-return');
  });

  it('keeps the others when the trace is gone or cannot be read', async () => {
    const { operation, stores } = open();
    const rest = { acceptedAtMs: 100, engine: 'go-v1', llmCalls: [] };
    expect(await operationTiming({ ...operation, traceS3Key: null }, page)).toMatchObject(rest);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(stores.recordings, 'getFileByteArray').mockRejectedValue(new Error('timeout'));
    expect(await operationTiming(operation, page)).toMatchObject(rest);
    expect(console.error).toHaveBeenCalledOnce();
  });
});
