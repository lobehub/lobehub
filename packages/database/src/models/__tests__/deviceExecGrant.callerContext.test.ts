// @vitest-environment node
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import {
  agentOperations,
  agents,
  channelJobs,
  channelMembers,
  channelMessages,
  channels,
  users,
  workspaces,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { resolveExecCallerContext } from '../deviceExecGrant';

const db: LobeChatDatabase = await getTestDB();

const owner = 'exec-caller-owner';
const stranger = 'exec-caller-stranger';
const workspaceId = 'exec-caller-ws';
const agentId = 'exec-caller-agent';
const channelId = 'exec-caller-channel';

let personMemberId: string;
let agentMemberId: string;
let messageId: string;

beforeEach(async () => {
  await db.insert(users).values([{ id: owner }, { id: stranger }]);
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: 'WS', primaryOwnerId: owner, slug: workspaceId });
  await db.insert(agents).values({ id: agentId, userId: owner });
  await db.insert(channels).values({ id: channelId, title: 'Team', userId: owner, workspaceId });

  const [person] = await db
    .insert(channelMembers)
    .values({ actorType: 'user', channelId, role: 'member', userId: owner })
    .returning();
  const [agentMember] = await db
    .insert(channelMembers)
    .values({ actorType: 'agent', agentId, channelId, config: {}, name: 'Coder' })
    .returning();
  const [message] = await db
    .insert(channelMessages)
    .values({
      channelId,
      content: 'build it',
      requestKey: 'exec-caller-request',
      routingStatus: 'directed',
      sequence: 1,
      userId: owner,
    })
    .returning();

  personMemberId = person.id;
  agentMemberId = agentMember.id;
  messageId = message.id;
});

afterEach(async () => {
  await db.delete(users);
  // Operations outlive their user (no foreign key), so remove the ones this file made.
  await db
    .delete(agentOperations)
    .where(inArray(agentOperations.id, ['foreign-op', 'agent-op', 'bare-op']));
});

describe('resolveExecCallerContext', () => {
  it('resolves nothing when the caller has no operation', async () => {
    expect(await resolveExecCallerContext(db, { userId: owner })).toEqual({});
    expect(await resolveExecCallerContext(db, { operationId: null, userId: owner })).toEqual({});
    expect(await resolveExecCallerContext(db, { operationId: '', userId: owner })).toEqual({});
  });

  it('keeps only the operation id when it is unknown or belongs to someone else', async () => {
    expect(
      await resolveExecCallerContext(db, { operationId: 'missing-op', userId: owner }),
    ).toEqual({ operationId: 'missing-op' });

    await db.insert(agentOperations).values({
      agentId,
      id: 'foreign-op',
      status: 'running',
      userId: stranger,
      workspaceId,
    });

    expect(
      await resolveExecCallerContext(db, { operationId: 'foreign-op', userId: owner }),
    ).toEqual({ operationId: 'foreign-op' });
  });

  it('answers the Agent, and the Channel of a Channel job, for the run', async () => {
    await db.insert(agentOperations).values({
      agentId,
      id: 'agent-op',
      status: 'running',
      userId: owner,
      workspaceId,
    });

    expect(await resolveExecCallerContext(db, { operationId: 'agent-op', userId: owner })).toEqual({
      agentId,
      channelId: undefined,
      operationId: 'agent-op',
    });

    await db.insert(channelJobs).values({
      channelId,
      memberId: agentMemberId,
      messageId,
      operationId: 'agent-op',
      requesterMemberId: personMemberId,
    });

    expect(await resolveExecCallerContext(db, { operationId: 'agent-op', userId: owner })).toEqual({
      agentId,
      channelId,
      operationId: 'agent-op',
    });
  });

  it('leaves an Agent and a Channel unset for an operation with neither', async () => {
    await db.insert(agentOperations).values({
      id: 'bare-op',
      status: 'running',
      userId: owner,
      workspaceId,
    });

    expect(await resolveExecCallerContext(db, { operationId: 'bare-op', userId: owner })).toEqual({
      agentId: undefined,
      channelId: undefined,
      operationId: 'bare-op',
    });
  });
});
