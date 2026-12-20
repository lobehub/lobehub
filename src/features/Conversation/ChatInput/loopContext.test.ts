import { type LoopContext, loopContextSchema } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import { LoopRequestError } from '@/services/agentLoop';

import {
  branchOperation,
  confirmedBudget,
  draftTokens,
  includeDraft,
  inputCapacity,
  isContextCommand,
  readLoopContext,
} from './loopContext';

const query = { agentId: 'agent', model: 'model', provider: 'provider', topicId: 'topic' };
const preview: LoopContext = {
  estimated: true,
  estimator: 'utf8-struct-v1',
  input: 12,
  model: 'model',
  provider: 'provider',
  remaining: 3,
  reserved: 5,
  sections: [],
  window: 20,
};
const last = { ...preview, estimated: false, model: 'previous', input: 8 };
const summary = {
  generation: 1,
  historyRev: 9,
  last,
  operationId: 'op1',
  preview,
  turnId: 'turn1',
};

describe('read-only Loop context', () => {
  it.each(['prepared', 'unknown', 'not_sent'])(
    'does not replace the last confirmed request with %s',
    (disposition) => {
      const prior = { ...summary, last: { ...last, disposition: 'sent' } };
      const next = { ...summary, last: { ...last, model: 'next', disposition } };
      expect(confirmedBudget(next, prior).last).toEqual(prior.last);
      expect(confirmedBudget({ ...next, generation: 2 }, prior).last).toBeUndefined();
      expect(
        confirmedBudget({ ...next, last: { ...next.last, disposition: 'rejected' } }, prior).last
          ?.model,
      ).toBe('next');
      expect(confirmedBudget(next).last).toBeUndefined();
    },
  );
  it('preserves a genuine zero timing and distinguishes estimates and partial throughput', () => {
    const speed = {
      firstTokenMs: 0,
      firstKind: 'reasoning',
      visibleMs: 650,
      partial: true,
      overallTokensPerSecond: 43.33,
      tokensPerSecond: 50,
      source: 'estimated',
    };
    expect(loopContextSchema.parse({ ...last, speed }).speed).toEqual(speed);
    for (const invalid of [
      { firstKind: 'heartbeat' },
      { visibleMs: -1 },
      { visibleMs: 0.1 },
      { overallTokensPerSecond: -2 },
      { partial: 1 },
    ]) {
      expect(
        loopContextSchema.safeParse({ ...last, speed: { ...speed, ...invalid } }).success,
      ).toBe(false);
    }
  });
  it('selects the latest operation on the visible topic and branch only', () => {
    const assistant = {
      role: 'assistant',
      topicId: 'topic',
      threadId: 'branch',
      metadata: { operationId: 'old' },
    };
    const messages = [
      assistant,
      { ...assistant, metadata: { operationId: 'target' } },
      { ...assistant, metadata: { copied: true, operationId: 'from-source' } },
      { ...assistant, role: 'user' },
      { ...assistant, topicId: 'other' },
      { ...assistant, threadId: 'other' },
      { ...assistant, threadId: null, metadata: { operationId: 'main' } },
    ];
    expect(branchOperation(messages, 'topic', 'branch')).toBe('target');
    expect(branchOperation(messages, 'topic')).toBe('main');
    expect(branchOperation(messages, 'topic', 'new')).toBeUndefined();
    expect(branchOperation(messages, undefined)).toBeUndefined();
  });
  it('recognizes only a standalone command', () => {
    expect(isContextCommand(' /context\n')).toBe(true);
    expect(isContextCommand('use /context')).toBe(false);
    expect(isContextCommand('/context extra')).toBe(false);
    expect(draftTokens('/context')).toBe(0);
  });

  it('counts a local user message with the server text estimator, including escapes and code points', () => {
    expect(draftTokens('abcd')).toBe(5);
    expect(draftTokens('中文🙂')).toBe(7);
    expect(draftTokens('"\\\n')).toBe(6);
    const next = includeDraft(preview, '中文🙂');
    expect(next).toMatchObject({ input: 19, remaining: -4, overage: 4 });
    expect(next.sections).toEqual([{ estimated: true, id: 'draft', label: '', tokens: 7 }]);
    expect(preview.sections).toEqual([]);
    expect(includeDraft(preview, '/context')).toBe(preview);
  });
  it('separates room for more input from room before compression and recalculates both for drafts', () => {
    const base = { ...preview, compressionThreshold: 13, compression: 'none' };
    expect(inputCapacity(base)).toEqual({ available: 3, beforeCompression: 1, percent: 60 });
    const next = includeDraft(base, 'hello');
    expect(inputCapacity(next)).toEqual({ available: 0, beforeCompression: 0, percent: 90 });
    expect(next.compression).toBe('may_compress');
    expect(base.compression).toBe('none');
    expect(inputCapacity(preview)?.beforeCompression).toBeUndefined();
  });
  it('avoids percentages and false remaining capacity when media or context size is missing', () => {
    expect(inputCapacity({ ...preview, unknown: ['window'] })).toBeUndefined();
    expect(inputCapacity({ ...preview, window: 0 })).toBeUndefined();
    expect(inputCapacity({ ...preview, unknown: ['media_tokens'] })).toBeUndefined();
    expect(inputCapacity(preview, true)).toBeUndefined();
  });

  it('uses a branch preview without an operation and keeps the previous usage after a model switch', async () => {
    const alternate = { ...query, model: 'next' };
    const client = {
      context: vi.fn().mockResolvedValue(summary),
      preview: vi.fn().mockResolvedValue({ ...preview, model: 'next' }),
    };
    await expect(readLoopContext(client, alternate)).resolves.toMatchObject({
      preview: { model: 'next' },
    });
    expect(client.context).not.toHaveBeenCalled();
    await expect(readLoopContext(client, query, 'op1', undefined, true)).resolves.toEqual(summary);
    expect(client.preview).toHaveBeenCalledTimes(1);
    await expect(readLoopContext(client, alternate, 'op1')).resolves.toMatchObject({
      last,
      preview: { model: 'next' },
    });
    expect(client.preview).toHaveBeenLastCalledWith(alternate, undefined);
  });
  it('reads the current manual range even when a settled operation used the same model', async () => {
    const manualCompaction = {
      firstMessageId: 'a',
      lastMessageId: 'b',
      messageCount: 2,
      beforeTokens: 90,
      afterTokens: 5,
    };
    const client = {
      context: vi.fn().mockResolvedValue(summary),
      preview: vi
        .fn()
        .mockResolvedValueOnce({ ...preview, manualCompaction })
        .mockResolvedValueOnce(preview),
    };
    expect(await readLoopContext(client, query, 'op1')).toMatchObject({
      last,
      preview: { manualCompaction },
    });
    expect((await readLoopContext(client, query, 'op1')).preview.manualCompaction).toBeUndefined();
    expect(client.preview).toHaveBeenCalledTimes(2);
  });

  it('does not display a previous operation or bypass an access denial', async () => {
    const client = {
      context: vi
        .fn()
        .mockResolvedValueOnce(summary)
        .mockRejectedValueOnce(new LoopRequestError(403)),
      preview: vi.fn(),
    };
    await expect(readLoopContext(client, query, 'op2')).rejects.toThrow('Unexpected');
    await expect(readLoopContext(client, query, 'op1')).rejects.toMatchObject({ status: 403 });
    expect(client.preview).not.toHaveBeenCalled();
  });
});
