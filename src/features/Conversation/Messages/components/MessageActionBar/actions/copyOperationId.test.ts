/**
 * @vitest-environment happy-dom
 */
import type { UIChatMessage } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { MessageActionContext } from '../types';
import { copyOperationIdAction } from './copyOperationId';

interface MockOperation {
  id: string;
  isRuntimeRoot?: boolean;
  metadata: { serverOperationId?: string };
  parentOperationId?: string;
}

const mocks = vi.hoisted(() => ({
  copyToClipboard: vi.fn(),
  messageOperationMap: {} as Record<string, string>,
  messageSuccess: vi.fn(),
  operations: {} as Record<string, MockOperation>,
  tail: { endsWithTool: false, failed: false, messageId: 'message-1' } as {
    endsWithTool: boolean;
    failed: boolean;
    messageId: string;
    operationId?: string;
  },
}));

vi.mock('../../../../store', () => ({
  dataSelectors: { getRowTail: () => () => mocks.tail },
  useConversationStore: (selector: (s: object) => unknown) => selector({}),
}));

vi.mock('@lobehub/ui', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const factories: ((original: typeof importOriginal) => unknown)[] = [
    () => ({
      copyToClipboard: mocks.copyToClipboard,
    }),
    async (importOriginal) => ({
      ...(await importOriginal<object>()),
      toast: { success: mocks.messageSuccess },
    }),
  ];
  const merged: Record<string, unknown> = { ...actual };
  for (const factory of factories) {
    const part = (await factory(importOriginal)) as Record<string, unknown>;
    for (const [key, value] of Object.entries(part)) if (value !== actual[key]) merged[key] = value;
  }
  return merged;
});

vi.mock('antd', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  App: { useApp: () => ({ message: { success: mocks.messageSuccess } }) },
}));

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (state: unknown) => unknown) =>
    selector({
      messageOperationMap: mocks.messageOperationMap,
      operations: mocks.operations,
    }),
}));

vi.mock('@/store/chat/selectors', () => ({
  operationSelectors: {
    // Test double for the parent-chain walk: climbs `parentOperationId` until
    // an op flagged `isRuntimeRoot` (stand-in for AI_RUNTIME_OPERATION_TYPES).
    findRootRuntimeOperation:
      (operationId: string) => (s: { operations: Record<string, MockOperation> }) => {
        let op: MockOperation | undefined = s.operations[operationId];
        while (op && !op.isRuntimeRoot) {
          op = op.parentOperationId ? s.operations[op.parentOperationId] : undefined;
        }
        return op;
      },
  },
}));

const build = (
  tail: { messageId?: string; operationId?: string } = {},
  role: MessageActionContext['role'] = 'assistant',
) => {
  mocks.tail = { endsWithTool: false, failed: false, messageId: 'message-1', ...tail };
  return renderHook(() =>
    copyOperationIdAction.useBuild({
      data: { content: 'Hello', role: 'assistant' } as UIChatMessage,
      id: 'message-1',
      role,
    }),
  ).result.current;
};

describe('copyOperationIdAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.messageOperationMap = {};
    mocks.operations = {};
  });

  it('stays in the menu, disabled, when no operation id is resolvable', async () => {
    const action = build();

    expect(action).toMatchObject({ disabled: true, key: 'copyOperationId' });
    await act(async () => action?.handleClick?.());
    expect(mocks.copyToClipboard).not.toHaveBeenCalled();
  });

  it('is absent on a user message, which no operation produced', () => {
    // The send operation maps to the user message too; its id is not what this copies.
    mocks.messageOperationMap = { 'message-1': 'op-local' };
    mocks.operations = { 'op-local': { id: 'op-local', isRuntimeRoot: true, metadata: {} } };

    expect(build({}, 'user')).toBeNull();
  });

  it('copies the provenance stamp persisted on the message', async () => {
    const action = build({ operationId: 'op-durable' });

    expect(action?.disabled).toBe(false);
    await act(async () => action?.handleClick?.());

    expect(mocks.copyToClipboard).toHaveBeenCalledWith('op-durable');
    expect(mocks.messageSuccess).toHaveBeenCalled();
  });

  it('prefers the durable stamp over the live runtime operation', async () => {
    mocks.messageOperationMap = { 'message-1': 'op-local' };
    mocks.operations = {
      'op-local': { id: 'op-local', isRuntimeRoot: true, metadata: {} },
    };

    const action = build({ operationId: 'op-durable' });

    await act(async () => action?.handleClick?.());

    expect(mocks.copyToClipboard).toHaveBeenCalledWith('op-durable');
  });

  it('walks the runtime chain to the root and prefers its server operation id', async () => {
    mocks.messageOperationMap = { 'message-1': 'op-child' };
    mocks.operations = {
      'op-child': { id: 'op-child', metadata: {}, parentOperationId: 'op-root' },
      'op-root': {
        id: 'op-root',
        isRuntimeRoot: true,
        metadata: { serverOperationId: 'op-server' },
      },
    };

    const action = build();

    await act(async () => action?.handleClick?.());

    expect(mocks.copyToClipboard).toHaveBeenCalledWith('op-server');
  });

  it('falls back to the local runtime operation id without a server id', async () => {
    mocks.messageOperationMap = { 'message-1': 'op-local' };
    mocks.operations = {
      'op-local': { id: 'op-local', isRuntimeRoot: true, metadata: {} },
    };

    const action = build();

    await act(async () => action?.handleClick?.());

    expect(mocks.copyToClipboard).toHaveBeenCalledWith('op-local');
  });

  it('is disabled when the mapped operation has no AI-runtime ancestor', () => {
    // messageOperationMap is last-write-wins: a later translate operation
    // can own the slot. Its id must not surface as the message's operation id.
    mocks.messageOperationMap = { 'message-1': 'op-translate' };
    mocks.operations = {
      'op-translate': { id: 'op-translate', metadata: {} },
    };

    expect(build()).toMatchObject({ disabled: true });
  });

  it('resolves the runtime operation through the last step of a multi-step reply', async () => {
    mocks.messageOperationMap = { 'block-1': 'op-block-local' };
    mocks.operations = {
      'op-block-local': { id: 'op-block-local', isRuntimeRoot: true, metadata: {} },
    };

    const action = build({ messageId: 'block-1' }, 'group');

    await act(async () => action?.handleClick?.());

    expect(mocks.copyToClipboard).toHaveBeenCalledWith('op-block-local');
  });
});
