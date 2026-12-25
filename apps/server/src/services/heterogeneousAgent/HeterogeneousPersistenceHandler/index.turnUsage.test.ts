// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetOperationStatesForTesting } from '.';
import { buildEvent, createHarness } from './testUtils';

const { onHeteroTurnUsage } = vi.hoisted(() => ({ onHeteroTurnUsage: vi.fn(async () => {}) }));

vi.mock('@/business/server/agent-run/heteroTurnUsage', () => ({ onHeteroTurnUsage }));
// Run the after-response work inline so the test sees it.
vi.mock('@/server/utils/scheduleAfterResponse', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  afterUnscoped: (work: () => unknown) => void work(),
}));

const usage = { totalInputTokens: 1, totalOutputTokens: 1, totalTokens: 2 };

describe('HeterogeneousPersistenceHandler turn usage', () => {
  beforeEach(() => {
    __resetOperationStatesForTesting();
    onHeteroTurnUsage.mockClear();
  });

  afterEach(() => {
    __resetOperationStatesForTesting();
  });

  it('hands each persisted main-agent turn usage to the deployment', async () => {
    const h = createHarness({
      assistantMessageId: 'asst-init',
      operationId: 'op-1',
      topicId: 'topic-1',
      userId: 'user-1',
      workspaceId: 'ws-1',
    });

    await h.handler.ingest({
      events: [
        buildEvent('stream_start', 0, { messageId: 'cc-1', sessionId: 'sess-A' }),
        buildEvent('step_complete', 1, {
          model: 'claude-opus-4-8',
          phase: 'turn_metadata',
          provider: 'claude-code',
          usage,
        }),
      ],
      operationId: 'op-1',
      topicId: 'topic-1',
    });

    expect(onHeteroTurnUsage).toHaveBeenCalledTimes(1);
    expect(onHeteroTurnUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 'asst-init',
        operationId: 'op-1',
        subagent: false,
        usage: expect.objectContaining({ totalTokens: 2 }),
        userId: 'user-1',
        workspaceId: 'ws-1',
      }),
    );
  });

  it('hands subagent turn usage over too, marked as a subagent turn', async () => {
    const h = createHarness({
      assistantMessageId: 'asst-init',
      operationId: 'op-1',
      topicId: 'topic-1',
      userId: 'user-1',
    });

    await h.handler.ingest({
      events: [
        buildEvent('stream_start', 0, { sessionId: 'sess-A' }),
        buildEvent('stream_chunk', 1, {
          chunkType: 'text',
          content: 'hi',
          subagent: {
            parentToolCallId: 'tc-spawn',
            spawnMetadata: { prompt: 'p', subagentType: 'Explore' },
            subagentMessageId: 'sub-1',
          },
        }),
        buildEvent('step_complete', 2, {
          phase: 'turn_metadata',
          subagent: {
            parentToolCallId: 'tc-spawn',
            spawnMetadata: { prompt: 'p', subagentType: 'Explore' },
            subagentMessageId: 'sub-1',
          },
          usage,
        }),
      ],
      operationId: 'op-1',
      topicId: 'topic-1',
    });

    expect(onHeteroTurnUsage).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: 'op-1', subagent: true, userId: 'user-1' }),
    );
  });

  it('reports nothing when the run has no user to attribute it to', async () => {
    const h = createHarness({
      assistantMessageId: 'asst-init',
      operationId: 'op-1',
      topicId: 'topic-1',
    });

    await h.handler.ingest({
      events: [
        buildEvent('stream_start', 0, { messageId: 'cc-1', sessionId: 'sess-A' }),
        buildEvent('step_complete', 1, { phase: 'turn_metadata', usage }),
      ],
      operationId: 'op-1',
      topicId: 'topic-1',
    });

    expect(onHeteroTurnUsage).not.toHaveBeenCalled();
  });
});
