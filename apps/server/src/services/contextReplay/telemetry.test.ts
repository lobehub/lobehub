import type { ContextReplayHistoryReport } from '@lobechat/context-engine';
import type { ContextReplaySnapshot } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { redactRevokedSnapshots } from './index';
import {
  countContextSources,
  describeContextSource,
  reportContextHistoryInvalidated,
  reportSuspectedContextLoss,
  summarizeInvalidation,
} from './telemetry';

const snapshot = (sourceIds: string[]): ContextReplaySnapshot => ({
  changes: [],
  invocationId: 'inv',
  sessionKey: 'k',
  sourceIds,
  version: 1,
});

const report = (overrides: Partial<ContextReplayHistoryReport> = {}) => ({
  boundaryApplied: false,
  droppedUserMessages: 0,
  historyAfter: 5,
  historyBefore: 5,
  invalidatedSnapshots: 0,
  reasons: [],
  reset: false,
  revokedSources: [],
  ...overrides,
});

const loggedEvent = (spy: ReturnType<typeof vi.spyOn>) =>
  JSON.parse(spy.mock.calls[0][3] as string) as Record<string, unknown>;

afterEach(() => vi.restoreAllMocks());

describe('context replay telemetry', () => {
  it('keeps only the source kind and whether its id was empty', () => {
    expect(describeContextSource('file:file_abc')).toBe('file:');
    expect(describeContextSource('file:')).toBe('file:(empty)');
    expect(describeContextSource('memory:preferences:m1')).toBe('memory:');
    expect(describeContextSource('document-read:doc_1')).toBe('document-read:');
    expect(countContextSources(['file:a', 'file:b', 'file:', 'file:'])).toEqual({
      'file:': 2,
      'file:(empty)': 1,
    });
  });

  it('summarizes which snapshots were invalidated and by which sources', () => {
    const original = {
      m1: snapshot(['file:', 'tool:web']),
      m2: snapshot(['memory:preferences:p1']),
      m3: snapshot(['tool:web']),
    };
    const revoked = ['file:', 'memory:preferences:p1'];
    const redacted = redactRevokedSnapshots(original, revoked);
    expect(summarizeInvalidation(redacted, original, revoked)).toEqual({
      snapshotIds: ['m1'],
      sources: ['file:'],
    });
    expect(summarizeInvalidation(original, original, [])).toBeUndefined();
  });

  it('logs one structured line per invalidation without source ids', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    reportContextHistoryInvalidated({
      invalidation: { snapshotIds: ['m1', 'm2', 'inv'], sources: ['file:', 'file:secret_id'] },
      invocationId: 'inv',
      operationId: 'op_1',
      outcome: 'reset',
      path: 'build',
      report: report({
        droppedUserMessages: 2,
        historyAfter: 1,
        reasons: ['revoked_source', 'invalidated_snapshot'],
        reset: true,
        revokedSources: ['file:'],
      }),
      stepIndex: 2,
      topicId: 'tpc_1',
      userId: 'u_1',
      workspaceId: 'ws_1',
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0].slice(0, 3)).toEqual([
      '[%s][%d] context history invalidated: %s',
      'op_1',
      2,
    ]);
    expect(warn.mock.calls[0][3]).not.toContain('secret_id');
    expect(loggedEvent(warn)).toMatchObject({
      event: 'context_history_invalidated',
      historyAfter: 1,
      historyBefore: 5,
      invalidatedMessages: 2,
      invalidatedSnapshots: 3,
      operationId: 'op_1',
      outcome: 'reset',
      path: 'build',
      reasons: ['revoked_source', 'invalidated_snapshot'],
      sources: { 'file:': 1, 'file:(empty)': 1 },
      stepIndex: 2,
      topicId: 'tpc_1',
      userId: 'u_1',
      workspaceId: 'ws_1',
    });
  });

  it('flags a turn that lost its history unless compression shortened it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scope = { operationId: 'op', stepIndex: 0, topicId: 'tpc', userId: 'u' };
    reportSuspectedContextLoss({ ...scope, compressed: false, report: report() });
    reportSuspectedContextLoss({
      ...scope,
      compressed: true,
      report: report({ historyAfter: 1 }),
    });
    expect(warn).not.toHaveBeenCalled();

    reportSuspectedContextLoss({
      ...scope,
      compressed: false,
      report: report({ boundaryApplied: true, droppedUserMessages: 2, historyAfter: 1 }),
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(loggedEvent(warn)).toMatchObject({
      boundaryApplied: true,
      event: 'suspected_context_loss',
      historyAfter: 1,
      historyBefore: 5,
      reset: false,
      topicId: 'tpc',
    });
  });
});
