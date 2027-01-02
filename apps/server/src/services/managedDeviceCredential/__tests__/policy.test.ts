// @vitest-environment node
import { randomUUID } from 'node:crypto';

import type { LobeChatDatabase } from '@lobechat/database';
import {
  agents,
  tasks,
  topics,
  users,
  userSettings,
  workspaceMembers,
  workspaces,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import type { TaskRunTrigger } from '@lobechat/types';
import { channelRunMetadata } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { taskRunMetadata } from '@/server/services/taskRunner/runProvenance';

import {
  ATTACHED_CREDENTIALS_FIELD,
  coveredByApprovalPolicy,
  TASK_CREDENTIAL_RUN_FIELD,
} from '../policy';

const TOOL_KEY = 'lobe-creds/authorizeDeviceCredential';
const headless = { approvalMode: 'headless' } as const;

let db: LobeChatDatabase;
const userId = randomUUID();
const otherUserId = randomUUID();
const agentId = randomUUID();
const taskId = randomUUID();
const chatTopicId = randomUUID();

const saveSetting = (humanIntervention: object) =>
  db
    .insert(userSettings)
    .values({ id: userId, tool: { humanIntervention } })
    .onConflictDoUpdate({ set: { tool: { humanIntervention } }, target: userSettings.id });
const updateTask = (patch: Partial<typeof tasks.$inferInsert>) =>
  db.update(tasks).set(patch).where(eq(tasks.id, taskId));
const covered = (
  ctx: Parameters<typeof coveredByApprovalPolicy>[0],
  trigger: TaskRunTrigger | null = 'schedule',
) =>
  coveredByApprovalPolicy(ctx, {
    db,
    key: 'staging-db',
    metadata: trigger ? taskRunMetadata(taskId, trigger) : {},
    userId,
  });
const scheduled = { taskId, userInterventionConfig: headless };

describe('coveredByApprovalPolicy', () => {
  beforeAll(async () => {
    db = await getTestDB();
  });
  beforeEach(async () => {
    await db.insert(users).values([{ id: userId }, { id: otherUserId }]);
    await db.insert(agents).values({ id: agentId, userId });
    await db.insert(topics).values({ id: chatTopicId, userId });
    await db
      .insert(tasks)
      .values({ createdByUserId: userId, id: taskId, identifier: 'T-1', instruction: 'x', seq: 1 });
    await saveSetting({ approvalMode: 'auto-run' });
  });
  afterEach(async () => {
    await db.delete(users).where(eq(users.id, userId));
    await db.delete(users).where(eq(users.id, otherUserId));
  });

  it('follows the mode a conversation carries', async () => {
    const chat = (
      userInterventionConfig: Parameters<typeof covered>[0]['userInterventionConfig'],
    ) => covered({ userInterventionConfig }, null);
    expect(await chat({ approvalMode: 'auto-run' })).toBe(true);
    expect(await chat({ allowList: [TOOL_KEY], approvalMode: 'allow-list' })).toBe(true);
    expect(
      await chat({
        allowList: ['builtin-vaults/authorizeDeviceCredential'],
        approvalMode: 'allow-list',
      }),
    ).toBe(true);
    expect(await chat({ allowList: [TOOL_KEY], approvalMode: 'manual' })).toBe(true);
    expect(await chat({ approvalMode: 'manual' })).toBe(false);
    expect(await chat({ allowList: ['other/tool'], approvalMode: 'allow-list' })).toBe(false);
    expect(await chat(undefined)).toBe(false);
  });

  it('covers only the credentials the requester attached to the message', async () => {
    const attached = (
      key: string,
      ctx: Partial<Parameters<typeof coveredByApprovalPolicy>[0]> = {},
      extraMetadata: Record<string, unknown> = {},
    ) =>
      coveredByApprovalPolicy(
        { userInterventionConfig: headless, ...ctx },
        {
          db,
          key,
          metadata: { [ATTACHED_CREDENTIALS_FIELD]: ['staging-db'], ...extraMetadata },
          userId,
        },
      );

    expect(await attached('staging-db')).toBe(true);
    expect(await attached('production-db')).toBe(false);
    expect(await attached('staging-db', { isSubAgent: true })).toBe(false);
    expect(await attached('staging-db', { botContext: { platform: 'discord' } as any })).toBe(
      false,
    );
    expect(await attached('staging-db', {}, channelRunMetadata({ requesterAuthored: false }))).toBe(
      false,
    );
  });

  it('covers the keys a Task tick carries from the allowance on the Task, whatever the saved setting', async () => {
    await saveSetting({ approvalMode: 'manual' });
    const tick = (ctx: Partial<Parameters<typeof coveredByApprovalPolicy>[0]> = {}) =>
      coveredByApprovalPolicy(
        { ...scheduled, ...ctx },
        {
          db,
          key: 'staging-db',
          metadata: {
            ...taskRunMetadata(taskId, 'schedule'),
            [ATTACHED_CREDENTIALS_FIELD]: ['staging-db'],
            [TASK_CREDENTIAL_RUN_FIELD]: true,
          },
          userId,
        },
      );

    expect(await tick()).toBe(true);
    expect(await tick({ isSubAgent: true })).toBe(false);
    expect(await tick({ botContext: { platform: 'discord' } as any })).toBe(false);
    // Without the allowance the same tick still needs the saved setting.
    expect(await covered(scheduled)).toBe(false);
  });

  it('covers the owner scheduled or heartbeat Task only when their saved setting would', async () => {
    expect(await covered(scheduled)).toBe(true);
    expect(await covered(scheduled, 'heartbeat')).toBe(true);

    await saveSetting({ approvalMode: 'manual' });
    expect(await covered(scheduled)).toBe(false);
    await saveSetting({ allowList: [TOOL_KEY], approvalMode: 'allow-list' });
    expect(await covered(scheduled)).toBe(true);
    await db.delete(userSettings).where(eq(userSettings.id, userId));
    expect(await covered(scheduled)).toBe(false);
  });

  it('refuses every unattended run that is not shown to be the owner automation', async () => {
    // Bot channel, sub-agent, webhook and inbox runs: headless, but no Task tick.
    expect(await covered({ userInterventionConfig: headless }, null)).toBe(false);
    expect(await covered({ ...scheduled, botContext: { platform: 'discord' } as any })).toBe(false);
    expect(await covered({ ...scheduled, isSubAgent: true })).toBe(false);
    // A run someone started by hand or a goal started may carry an extra prompt.
    expect(await covered(scheduled, 'manual')).toBe(false);
    expect(await covered(scheduled, 'goal')).toBe(false);
    // The stamp names another Task than the one the run says it is.
    expect(await covered({ ...scheduled, taskId: 'another-task' })).toBe(false);
    expect(await covered({ userInterventionConfig: headless })).toBe(false);

    await updateTask({ createdByUserId: otherUserId });
    expect(await covered(scheduled)).toBe(false);
  });

  it('accepts a Task an agent wrote only from an ordinary chat of the owner', async () => {
    const fromTopic = (topicId: string) =>
      updateTask({ context: { origin: { topicId } }, createdByAgentId: agentId });

    await fromTopic(chatTopicId);
    expect(await covered(scheduled)).toBe(true);

    await db
      .update(topics)
      .set({ metadata: { bot: { platform: 'discord' } } as any })
      .where(eq(topics.id, chatTopicId));
    expect(await covered(scheduled)).toBe(false);
    await db
      .update(topics)
      .set({ metadata: null, trigger: 'webhook' })
      .where(eq(topics.id, chatTopicId));
    expect(await covered(scheduled)).toBe(false);

    // The conversation is gone, or the Task names none: nothing shows who asked.
    await fromTopic(randomUUID());
    expect(await covered(scheduled)).toBe(false);
    await updateTask({ context: {}, createdByAgentId: agentId });
    expect(await covered(scheduled)).toBe(false);
  });

  it('covers the requester own top-level Channel run only when their saved setting would', async () => {
    const workspaceId = randomUUID();
    const channelTopicId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'Channel WS', primaryOwnerId: userId, slug: workspaceId });
    await db.insert(workspaceMembers).values([
      { userId, workspaceId },
      { userId: otherUserId, workspaceId },
    ]);
    await db.insert(topics).values({ id: channelTopicId, trigger: 'channel', userId, workspaceId });

    const channelCovered = (
      ctxOverride: Partial<Parameters<typeof coveredByApprovalPolicy>[0]> = {},
      runOverride: Partial<Parameters<typeof coveredByApprovalPolicy>[1]> = {},
    ) =>
      coveredByApprovalPolicy(
        { topicId: channelTopicId, userInterventionConfig: headless, ...ctxOverride },
        {
          db,
          key: 'staging-db',
          metadata: channelRunMetadata({ requesterAuthored: true }),
          topicId: channelTopicId,
          trigger: 'channel',
          userId,
          workspaceId,
          ...runOverride,
        },
      );

    expect(await channelCovered()).toBe(true);

    await saveSetting({ approvalMode: 'manual' });
    expect(await channelCovered()).toBe(false);
    await saveSetting({ allowList: ['other/tool'], approvalMode: 'allow-list' });
    expect(await channelCovered()).toBe(false);
    await saveSetting({ allowList: [TOOL_KEY], approvalMode: 'allow-list' });
    expect(await channelCovered()).toBe(true);
    await db.delete(userSettings).where(eq(userSettings.id, userId));
    expect(await channelCovered()).toBe(false);

    await saveSetting({ approvalMode: 'auto-run' });
    // The trigger and the topic do not say who wrote the request: another Agent's question, a
    // relay or an answer brought back runs as the same requester. Only the dispatcher's record
    // that the requester typed it counts.
    expect(await channelCovered({}, { metadata: {} })).toBe(false);
    expect(await channelCovered({}, { metadata: null })).toBe(false);
    expect(
      await channelCovered({}, { metadata: channelRunMetadata({ requesterAuthored: false }) }),
    ).toBe(false);
    expect(
      await channelCovered({}, { metadata: { channelRun: { requesterAuthored: 'true' } } }),
    ).toBe(false);
    // Inbound webhook / share / untagged / child runs inside a Channel topic stay closed.
    expect(await channelCovered({}, { trigger: 'webhook' })).toBe(false);
    expect(await channelCovered({}, { trigger: 'agent-share' })).toBe(false);
    expect(await channelCovered({}, { trigger: null })).toBe(false);
    expect(await channelCovered({}, { parentOperationId: 'op-parent' })).toBe(false);
    expect(await channelCovered({ isSubAgent: true })).toBe(false);
    expect(await channelCovered({ botContext: { platform: 'discord' } as any })).toBe(false);
    expect(
      await channelCovered({
        agentShareVisitor: { shareId: 'shr_1', visitorUserId: otherUserId } as any,
      }),
    ).toBe(false);
    expect(await channelCovered({ topicId: chatTopicId })).toBe(false);
    expect(await channelCovered({ topicId: undefined })).toBe(false);
    expect(await channelCovered({}, { topicId: null })).toBe(false);
    // Ordinary chat topic with a forged channel operation trigger stays closed.
    expect(await channelCovered({ topicId: chatTopicId }, { topicId: chatTopicId })).toBe(false);

    // Another workspace member's Channel topic, a share-visitor topic, or bot metadata stays closed.
    const teammateTopicId = randomUUID();
    const visitorTopicId = randomUUID();
    await db.insert(topics).values([
      { id: teammateTopicId, trigger: 'channel', userId: otherUserId, workspaceId },
      {
        id: visitorTopicId,
        senderId: otherUserId,
        trigger: 'channel',
        userId,
        workspaceId,
      },
    ]);
    expect(await channelCovered({ topicId: teammateTopicId }, { topicId: teammateTopicId })).toBe(
      false,
    );
    expect(await channelCovered({ topicId: visitorTopicId }, { topicId: visitorTopicId })).toBe(
      false,
    );

    await db
      .update(topics)
      .set({ metadata: { bot: { platform: 'discord' } } as any })
      .where(eq(topics.id, channelTopicId));
    expect(await channelCovered()).toBe(false);
    await db
      .update(topics)
      .set({ metadata: { botCreator: { userId } } as any })
      .where(eq(topics.id, channelTopicId));
    expect(await channelCovered()).toBe(false);
  });
});
