import { beforeEach, describe, expect, it } from 'vitest';

import type { ChatStore } from '@/store/chat/store';

import { ClientMessageTransport } from './ClientMessageTransport';

const messageKey = 'agent-1_topic-1';
const operationId = 'operation-1';

const createStore = (messages: unknown[]) =>
  ({
    dbMessagesMap: { [messageKey]: messages },
    operations: {
      [operationId]: {
        abortController: new AbortController(),
        context: { agentId: 'agent-1', topicId: 'topic-1' },
        id: operationId,
        metadata: {},
        status: 'running',
        type: 'execAgentRuntime',
      },
    },
  }) as unknown as ChatStore;

const createTransport = (store: ChatStore) =>
  new ClientMessageTransport(() => store, messageKey, operationId);

describe('ClientMessageTransport.findById', () => {
  beforeEach(() => {});

  it('finds a message nested inside assistantGroup children of a compressed group', async () => {
    // A compacted turn is stored as a `compressedGroup` row whose members are
    // folded through conversation-flow: the compressedMembers list holds an
    // assistantGroup virtual node, which in turn holds the original assistant
    // rows on `children`. The compression executor passes such a member id
    // forward as the next call_llm parent, so this lookup must descend through
    // compressedMessages and the group's children — #24167.
    const store = createStore([
      {
        compressedMessages: [
          {
            children: [
              { content: 'First step', id: 'assistant-1', role: 'assistant' },
              { content: 'Second step', id: 'assistant-2', role: 'assistant' },
            ],
            id: 'assistant-1',
            role: 'assistantGroup',
          },
        ],
        id: 'summary',
        role: 'compressedGroup',
      },
    ]);

    const found = await createTransport(store).findById('assistant-2');

    expect(found?.id).toBe('assistant-2');
  });

  it('finds a plain compressed group member', async () => {
    const store = createStore([
      {
        compressedMessages: [{ content: 'Previous answer', id: 'member-1', role: 'assistant' }],
        id: 'summary',
        role: 'compressedGroup',
      },
    ]);

    const found = await createTransport(store).findById('member-1');

    expect(found?.id).toBe('member-1');
  });

  it('returns undefined for an id that is not present', async () => {
    const store = createStore([]);

    await expect(createTransport(store).findById('missing-1')).resolves.toBeUndefined();
  });
});
