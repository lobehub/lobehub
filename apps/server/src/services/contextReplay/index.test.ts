import { expect, it, vi } from 'vitest';

import { logContextLoss, maskContextSource, redactRevokedSnapshots } from './index';

it('does not return raw private input after a source is revoked', () => {
  const result = redactRevokedSnapshots(
    {
      a1: {
        invocationId: 'a1',
        sessionKey: 'openai:gpt-4',
        version: 1,
        sourceIds: ['document:private'],
        system: [{ role: 'system', content: 'PRIVATE PROMPT' }],
        changes: [
          {
            key: 'memory',
            sourceIds: [],
            messages: [{ id: 'm1', role: 'user', content: 'PRIVATE MEMORY' }],
          },
        ],
      },
    },
    ['document:private'],
  );
  expect(JSON.stringify(result)).not.toContain('PRIVATE');
  expect(result.a1.invalidated).toBe(true);
});

it('keeps a snapshot whose only revoked source is an earlier document read', () => {
  const result = redactRevokedSnapshots(
    {
      a1: {
        invocationId: 'a1',
        sessionKey: 'openai:gpt-4',
        version: 1,
        sourceIds: ['document-read:file_gone', 'knowledgeBase:kb_1'],
        system: [{ role: 'system', content: 'AGENT PROMPT' }],
        changes: [],
      },
    },
    ['document-read:file_gone'],
  );
  expect(result.a1.invalidated).toBeUndefined();
  expect(JSON.stringify(result)).toContain('AGENT PROMPT');
});

it('masks a source down to its type and whether it named anything', () => {
  expect(maskContextSource('file:file_abc')).toBe('file:');
  expect(maskContextSource('file:')).toBe('file:(empty)');
  expect(maskContextSource('memory:preferences:m1')).toBe('memory:');
  expect(maskContextSource('document-read:doc_1')).toBe('document-read:');
  expect(maskContextSource('opaque')).toBe('(unknown)');
});

it('logs one structured line per loss, without source ids', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  logContextLoss({
    agentId: 'agt_1',
    event: 'history_reset',
    invalidatedSnapshots: 2,
    keptMessages: 1,
    operationId: 'op_1',
    requested: false,
    sources: ['file:', 'file:file_secret', 'file:file_other', 'file:file_secret'],
    stepIndex: 4,
    topicId: 'tpc_1',
    totalMessages: 12,
    userId: 'user_1',
    workspaceId: 'ws_1',
  });

  expect(warn).toHaveBeenCalledTimes(1);
  const [format, operationId, stepIndex, json] = warn.mock.calls[0];
  expect([format, operationId, stepIndex]).toEqual([
    '[%s][%s] context replay invalidated: %s',
    'op_1',
    4,
  ]);
  expect(json).not.toContain('file_secret');
  expect(JSON.parse(json as string)).toEqual({
    agentId: 'agt_1',
    event: 'history_reset',
    invalidatedSnapshots: 2,
    keptMessages: 1,
    requested: false,
    sources: { 'file:': 2, 'file:(empty)': 1 },
    topicId: 'tpc_1',
    totalMessages: 12,
    userId: 'user_1',
    workspaceId: 'ws_1',
  });
  warn.mockRestore();
});
