import type { HeteroSessionImportPayload } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agents, messages, topics, users, workspaces } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import type { AutomaticImportOptions } from '../automaticImport';
import { HeteroSessionImporterRepo } from '../index';

const userId = 'automatic-import-user';
const agentId = 'automatic-import-agent';
let db: LobeChatDatabase;

const session = (count = 1): HeteroSessionImportPayload => ({
  messages: Array.from({ length: count }, (_, index) => ({
    clientId: `claude-code-m${index}`,
    content: `message ${index}`,
    parentClientId: index > 0 ? `claude-code-m${index - 1}` : null,
    role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
  })),
  metadata: { heteroSessionId: 's1' },
  sessionId: 's1',
  source: 'claude-code',
  title: 'Session',
  topicClientId: 'claude-code-session-s1',
});

const sync = async (payload: HeteroSessionImportPayload, automatic: AutomaticImportOptions = {}) =>
  (
    await new HeteroSessionImporterRepo(db, userId).importSessions({
      agentId,
      automatic,
      sessions: [payload],
    })
  )[0];

describe('automatic session import', () => {
  beforeEach(async () => {
    db = await getTestDB();
    await db.delete(users);
    await db.insert(users).values([{ id: userId }, { id: 'someone-else' }]);
    await db.insert(agents).values({ id: agentId, title: 'Agent', userId });
    await db.insert(workspaces).values({
      id: 'ws-1',
      name: 'Workspace',
      primaryOwnerId: userId,
      slug: 'ws-1',
    });
  });

  it('follows a growing session', async () => {
    const first = await sync(session());
    expect(first).toMatchObject({ created: true, insertedMessages: 1 });

    const second = await sync(session(3), { continues: true });
    expect(second).toMatchObject({ created: false, insertedMessages: 2, topicId: first.topicId });
    expect(second.skippedReason).toBeUndefined();
  });

  it('leaves a conversation alone that went on in LobeHub', async () => {
    const { topicId } = await sync(session());
    await db.insert(messages).values({ content: 'typed here', role: 'user', topicId, userId });

    expect(await sync(session(3), { continues: true })).toMatchObject({
      insertedMessages: 0,
      skippedReason: 'continued',
      topicId,
    });
    expect(await db.select().from(messages).where(eq(messages.topicId, topicId))).toHaveLength(2);

    // A person who imports by hand still gets the new messages.
    const manual = await new HeteroSessionImporterRepo(db, userId).importSessions({
      agentId,
      sessions: [session(3)],
    });
    expect(manual[0].insertedMessages).toBe(2);
  });

  it.each([null, 'ws-1'])(
    'does not add a session a LobeHub run made (workspace: %s)',
    async (workspaceId) => {
      await db.insert(topics).values({
        id: 'live-topic',
        metadata: { heteroSessionId: 's1' },
        userId,
        workspaceId,
      });

      expect(await sync(session())).toMatchObject({
        skippedReason: 'linked',
        topicId: 'live-topic',
      });
      expect(await db.select().from(topics)).toHaveLength(1);
    },
  );

  it('skips a session that was imported in another space instead of failing', async () => {
    await db.insert(topics).values({
      clientId: 'claude-code-session-s1',
      id: 'workspace-topic',
      userId,
      workspaceId: 'ws-1',
    });

    expect(await sync(session())).toMatchObject({ skippedReason: 'linked' });
  });

  it('ignores the same session id of another person', async () => {
    await db.insert(topics).values({
      id: 'their-topic',
      metadata: { heteroSessionId: 's1' },
      userId: 'someone-else',
    });

    expect((await sync(session())).created).toBe(true);
  });

  it('does not bring back half a topic that was deleted for good', async () => {
    const { topicId } = await sync(session());
    await db.delete(topics).where(eq(topics.id, topicId));

    expect(await sync(session(3), { continues: true })).toMatchObject({
      created: false,
      skippedReason: 'trashed',
    });
    expect(await db.select().from(topics)).toHaveLength(0);
  });
});
