import { randomBytes } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { TOOL_CALL_ID_TOO_LONG_ERROR_NAME } from '@/utils/toolCallIdIssue';

import { getTestDB } from '../../../core/getTestDB';
import { messagePlugins, messages, sessions, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'message-tool-call-id-too-long-test';
const messageModel = new MessageModel(serverDB, userId);

// High-entropy, so Postgres cannot compress it under the btree entry limit.
const signature = randomBytes(6000).toString('base64');

const createToolMessage = (toolCallId: string) =>
  messageModel.create({
    content: '',
    plugin: { apiName: 'Bash', arguments: '{}', identifier: 'claude-code', type: 'default' },
    role: 'tool',
    sessionId: 's1',
    tool_call_id: toolCallId,
  });

beforeEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(sessions).values({ id: 's1', userId });
});

describe('MessageModel.create with a tool call id too long to index', () => {
  it('names an embedded Gemini thought signature and rolls the message back', async () => {
    const error = await createToolMessage(`call_1765432100__thought__${signature}`).catch(
      (e: unknown) => e,
    );

    expect(error).toMatchObject({
      name: TOOL_CALL_ID_TOO_LONG_ERROR_NAME,
      reason: 'embedded_thought_signature',
    });
    expect((error as Error).message).toContain('thought_signature_in_tool_call_id: false');
    expect(await serverDB.select().from(messages).where(eq(messages.userId, userId))).toEqual([]);
  });

  it('reports an overlong id without the signature shape neutrally', async () => {
    const error = await createToolMessage(`call_${signature.replaceAll(/[+/=]/g, 'x')}`).catch(
      (e: unknown) => e,
    );

    expect(error).toMatchObject({ name: TOOL_CALL_ID_TOO_LONG_ERROR_NAME, reason: 'too_long' });
    expect((error as Error).message).not.toMatch(/Gemini|LiteLLM/);
  });

  it('stores a normal tool call id as before', async () => {
    const { id } = await createToolMessage('toolu_01A09q90qw90lq917835lq9');

    const [row] = await serverDB.select().from(messagePlugins).where(eq(messagePlugins.id, id));
    expect(row.toolCallId).toBe('toolu_01A09q90qw90lq917835lq9');
  });
});
