import { messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import type { openVendor } from './vendor.testHelper';

export const now = new Date('2026-03-04T05:06:07Z');

export interface Place {
  agentId: string;
  db: LobeChatDatabase;
  /**
   * An ID of this run. Both engines keep facts under these outside of the
   * database, so no two runs may share one.
   */
  id: (name: string) => string;
  topicId: string;
  userId: string;
  vendor: Awaited<ReturnType<typeof openVendor>>;
}

export const dates = { createdAt: now, updatedAt: now };

/** Rows of a conversation that ended a while ago, one following from the other. */
export const past = async (
  { agentId, db, id, topicId, userId }: Place,
  rows: {
    content: string;
    role: 'assistant' | 'tool' | 'user';
    state?: Record<string, unknown>;
    tool?: {
      apiName: string;
      arguments: string;
      id: string;
      identifier: string;
      thoughtSignature?: string;
    };
  }[],
) => {
  const payload = (tool: object) => ({ ...tool, type: 'builtin' as const });
  await db.insert(messages).values(
    rows.map(({ content, role, tool }, index) => {
      const time = new Date(now.getTime() - 600_000 + (index + 1) * 1000);
      return {
        agentId,
        content,
        createdAt: time,
        id: id(`msg_${index + 1}`),
        parentId: index > 0 ? id(`msg_${index}`) : undefined,
        role,
        tools: role === 'assistant' && tool ? [payload(tool)] : undefined,
        topicId,
        updatedAt: time,
        userId,
      };
    }),
  );
  const plugins = rows.flatMap(({ role, state, tool }, index) =>
    role === 'tool' && tool
      ? [
          {
            ...payload({ ...tool, thoughtSignature: undefined }),
            id: id(`msg_${index + 1}`),
            state,
            toolCallId: tool.id,
            userId,
          },
        ]
      : [],
  );
  if (plugins.length > 0) await db.insert(messagePlugins).values(plugins);
};

/** Two finished rounds, one of them with a tool. */
export const earlier = (place: Place) => {
  const tool = {
    apiName: 'calculate',
    arguments: '{"expression":"1 + 1"}',
    id: 'call_old',
    identifier: 'lobe-calculator',
    thoughtSignature: 'c2lnbmF0dXJl',
  };
  return past(place, [
    { content: 'Hello', role: 'user' },
    { content: 'Hi.', role: 'assistant' },
    { content: 'What is 1 + 1?', role: 'user' },
    { content: '', role: 'assistant', tool },
    { content: '2', role: 'tool', tool },
    { content: 'It is 2.', role: 'assistant' },
  ]);
};

/** A round in which the model activated a tool by its former name. */
export const activatedBefore = (place: Place) => {
  const tool = {
    apiName: 'activateTools',
    arguments: '{"identifiers":["lobe-calculator"]}',
    id: 'call_old',
    identifier: 'lobe-activator',
  };
  const state = { activatedTools: [{ identifier: 'lobe-calculator', name: 'Calculator' }] };
  return past(place, [
    { content: 'Get ready to calculate.', role: 'user' },
    { content: '', role: 'assistant', tool },
    { content: 'Successfully activated tools.', role: 'tool', state, tool },
    { content: 'Ready.', role: 'assistant' },
  ]);
};

/** Two rounds that activated tools, one of which no longer exists. */
export const activatedOften = (place: Place) => {
  const activation = (id: string, ...identifiers: string[]) => ({
    state: { activatedTools: identifiers.map((identifier) => ({ identifier, name: identifier })) },
    tool: {
      apiName: 'activateTools',
      arguments: JSON.stringify({ identifiers }),
      id,
      identifier: 'lobe-activator',
    },
  });
  const first = activation('call_old_1', 'builtin-calculator', 'gone');
  const second = activation('call_old_2', 'lobe-agent-management', 'builtin-calculator');
  return past(place, [
    { content: 'Get ready to calculate.', role: 'user' },
    { content: '', role: 'assistant', tool: first.tool },
    { content: 'Successfully activated tools.', role: 'tool', ...first },
    { content: 'Ready.', role: 'assistant' },
    { content: 'And to manage agents.', role: 'user' },
    { content: '', role: 'assistant', tool: second.tool },
    { content: 'Successfully activated tools.', role: 'tool', ...second },
    { content: 'Ready again.', role: 'assistant' },
  ]);
};
