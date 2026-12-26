import type { LobeChatDatabase } from '@lobechat/database';
import { topics } from '@lobechat/database/schemas';

import { MessageModel } from '@/database/models/message';

import { createMockResponsesStream } from './helpers';

export interface ScriptedCall {
  args: Record<string, unknown>;
  id: string;
  name: string;
}

export interface ScriptedTurn {
  calls?: ScriptedCall[];
  text: string;
}

/** One scripted model turn as an OpenAI Responses stream. */
export const createScriptedTurn = ({ calls = [], text }: ScriptedTurn, turn: number) => {
  const itemId = `item_${turn}`;
  const response = { created_at: 0, id: `resp_${turn}`, model: 'gpt-5-pro', object: 'response' };
  const items = calls.map((call) => ({
    arguments: JSON.stringify(call.args),
    call_id: call.id,
    name: call.name,
    type: 'function_call',
  }));

  return createMockResponsesStream([
    { response: { ...response, output: [], status: 'in_progress' }, type: 'response.created' },
    {
      content_index: 0,
      delta: text,
      item_id: itemId,
      output_index: 0,
      type: 'response.output_text.delta',
    },
    ...items.map((item, index) => ({
      item,
      output_index: index + 1,
      type: 'response.output_item.added',
    })),
    {
      response: {
        ...response,
        output: [
          { content: [{ text, type: 'output_text' }], role: 'assistant', type: 'message' },
          ...items,
        ],
        status: 'completed',
        usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 },
      },
      type: 'response.completed',
    },
  ]);
};

export const search = (id: string, query = id): ScriptedCall => ({
  args: { query },
  id,
  name: 'lobe-web-browsing____search',
});

export interface HistoryFiller {
  /** Text that follows `Q1`. */
  first?: string;
  /** Text that follows `A2`, the newest message. */
  last?: string;
}

/**
 * A topic holding two finished turns: a plain answer, then an answer that used a
 * tool. Read back for display they are four items: Q1, A1, Q2 and one A2 group.
 */
export const seedHistory = async (
  db: LobeChatDatabase,
  userId: string,
  agentId: string,
  { first = '', last = '' }: HistoryFiller = {},
) => {
  const [topic] = await db.insert(topics).values({ agentId, title: 'Seeded', userId }).returning();
  const model = new MessageModel(db, userId);
  const add = (params: Record<string, unknown>) =>
    model.create({ agentId, topicId: topic.id, ...params } as any);

  const tool = {
    apiName: 'search',
    arguments: '{"query":"past"}',
    id: 'call_past',
    identifier: 'lobe-web-browsing',
    type: 'builtin',
  };
  const q1 = await add({ content: `Q1${first}`, role: 'user' });
  const a1 = await add({ content: 'A1', parentId: q1.id, role: 'assistant' });
  const q2 = await add({ content: 'Q2', parentId: a1.id, role: 'user' });
  const a2 = await add({ content: 'A2-step', parentId: q2.id, role: 'assistant', tools: [tool] });
  await add({
    content: 'past result',
    parentId: a2.id,
    plugin: tool,
    role: 'tool',
    tool_call_id: tool.id,
  });
  const answer = await add({ content: `A2${last}`, parentId: a2.id, role: 'assistant' });

  return { lastMessageId: answer.id, topicId: topic.id };
};

/**
 * Compact view of one request: what each conversation item says. System messages and
 * the context the engine adds by itself are left out; the text of an answer that calls
 * tools is not part of a Responses request, so only its calls show.
 */
export const outline = (body: any): string[] =>
  (body.input as any[]).flatMap((item) => {
    if (item.role === 'developer' || item.role === 'system') return [];
    if (item.type === 'function_call') return [`call:${item.call_id}`];
    if (item.type === 'function_call_output') return [`result:${item.call_id}`];
    if (item.type === 'reasoning') return [];

    const text: string =
      typeof item.content === 'string'
        ? item.content
        : (item.content ?? []).map((part: any) => part.text ?? '').join('');
    if (/^\s*<(?:runtime_context|context_update)/.test(text)) return [];
    // The marker word each scripted message starts with, after any injected header.
    const marker = text.match(/\b(?:Q\d|A\d(?:-step)?|S\d|PROMPT|STEER|SUMMARY)\b/)?.[0];
    return [marker ?? text.trim().slice(0, 60)];
  });
