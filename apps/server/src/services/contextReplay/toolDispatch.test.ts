import { AgentDocumentsIdentifier, LibraryManifest } from '@lobechat/builtin-tool-agent-documents';
import { eq } from 'drizzle-orm';
import { afterEach, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agents, messages, topics, users } from '@/database/schemas';

import { assertCurrentToolDispatch, getCurrentExecutionBinding } from './toolDispatch';

const db = await getTestDB();
const userId = 'fresh-tool-policy';
afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

it('requires the same visitor and personal agent when rechecking the live topic', async () => {
  const agentId = 'policy-agent';
  const topicId = 'policy-topic';
  const isolatedVisitorUserId = 'visitor';
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values([
    { id: agentId, userId },
    { id: 'other-agent', userId },
  ]);
  await db.insert(topics).values({ agentId, id: topicId, senderId: isolatedVisitorUserId, userId });
  const call = { agentId, db, isolatedVisitorUserId, topicId, userId };
  await expect(getCurrentExecutionBinding(call)).resolves.toBeDefined();
  for (const tool of [
    { apiName: 'search', identifier: 'lobe-web-browsing' },
    { apiName: 'listChannels', identifier: 'lobe-channel' },
  ]) {
    await expect(assertCurrentToolDispatch({ ...call, ...tool })).rejects.toThrow(
      /unavailable to this visitor/i,
    );
  }
  await expect(getCurrentExecutionBinding({ ...call, agentId: 'other-agent' })).rejects.toThrow(
    /no longer available/i,
  );
  await db.update(topics).set({ senderId: 'other-visitor' }).where(eq(topics.id, topicId));
  await expect(getCurrentExecutionBinding(call)).rejects.toThrow(/no longer available/i);
});

it("lets the owner's own run use a topic tagged with the person it answers, and no other read", async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: 'policy-agent', userId });
  await db
    .insert(topics)
    .values({ agentId: 'policy-agent', id: 'policy-topic', senderId: 'colleague', userId });
  const call = { agentId: 'policy-agent', db, topicId: 'policy-topic', userId };
  const tool = { apiName: 'search', identifier: 'lobe-web-browsing' };

  await expect(getCurrentExecutionBinding(call)).rejects.toThrow(/no longer available/i);

  const run = { ...call, includeShareVisitor: true };
  await expect(getCurrentExecutionBinding(run)).resolves.toBeDefined();
  await expect(assertCurrentToolDispatch({ ...run, ...tool })).resolves.toBeUndefined();
  // Ownership still decides: the person it answers cannot act on it.
  await expect(getCurrentExecutionBinding({ ...run, userId: 'colleague' })).rejects.toThrow();
});

it('reads current policy on every call and blocks a previously permitted builtin', async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: 'policy-agent', userId });
  await db.insert(topics).values({
    id: 'policy-topic',
    userId,
    agentId: 'policy-agent',
    metadata: { conversationMode: 'agent' },
  });
  const call = {
    db,
    userId,
    agentId: 'policy-agent',
    topicId: 'policy-topic',
    identifier: 'lobe-web-browsing',
    apiName: 'search',
  };
  await expect(assertCurrentToolDispatch(call)).resolves.toBeUndefined();
  await db
    .update(agents)
    .set({ plugins: [{ identifier: 'lobe-web-browsing', mode: 'disabled' }] })
    .where(eq(agents.id, 'policy-agent'));
  await expect(assertCurrentToolDispatch(call)).rejects.toThrow(/enabled/i);
});

it('checks the persisted agent opt-out even for calls from an earlier turn', async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: 'policy-agent', userId });
  const call = {
    agentId: 'policy-agent',
    apiName: 'injectCredsToSandbox',
    credentialKeys: ['infra'],
    db,
    identifier: 'lobe-creds',
    userId,
  };
  await expect(assertCurrentToolDispatch(call)).resolves.toBeUndefined();
  await db
    .update(agents)
    .set({ chatConfig: { disabledCredentialKeys: ['infra'] } })
    .where(eq(agents.id, call.agentId));
  await expect(assertCurrentToolDispatch(call)).rejects.toThrow(/credential is disabled/i);
  await expect(
    assertCurrentToolDispatch({ ...call, credentialKeys: ['new'] }),
  ).resolves.toBeUndefined();
});

it('compares explicit live pins with the invocation binding despite a stale running-device marker', async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: 'policy-agent', userId });
  await db.insert(topics).values({
    id: 'policy-topic',
    userId,
    agentId: 'policy-agent',
    metadata: {
      boundDeviceId: 'A',
      runningOperation: {
        operationId: 'op',
        assistantMessageId: 'device-assistant',
        deviceId: 'A',
        startedAt: new Date().toISOString(),
      },
    },
  });
  await db.insert(messages).values({
    id: 'device-assistant',
    role: 'assistant',
    userId,
    topicId: 'policy-topic',
    agentId: 'policy-agent',
  });
  const call = {
    db,
    userId,
    agentId: 'policy-agent',
    topicId: 'policy-topic',
    expectedBinding: { topicDeviceId: 'A', agentDeviceId: null },
    identifier: 'lobe-local-system',
    apiName: 'runCommand',
    expectedDeviceId: 'A',
  };
  const topic = await db.query.topics.findFirst({ where: eq(topics.id, 'policy-topic') });
  for (const boundDeviceId of ['B', undefined]) {
    await db
      .update(topics)
      .set({ metadata: { ...topic?.metadata, boundDeviceId } })
      .where(eq(topics.id, 'policy-topic'));
    await expect(assertCurrentToolDispatch(call)).rejects.toThrow(/device/i);
    await expect(
      assertCurrentToolDispatch({ ...call, identifier: 'lobe-web-browsing', apiName: 'search' }),
    ).resolves.toBeUndefined();
  }
});

/**
 * T-15152 regression: 378 tool results / 56 users refused with "Execution
 * device changed" in a loop, because dispatch compared the persisted pin with
 * the device the run was routed to.
 */
const seedPinned = async (metadata: Record<string, unknown>, agencyConfig?: object) => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: 'policy-agent', userId, agencyConfig: agencyConfig as any });
  await db.insert(topics).values({
    id: 'policy-topic',
    userId,
    agentId: 'policy-agent',
    metadata: { conversationMode: 'agent', ...metadata },
  });
  const base = { db, userId, agentId: 'policy-agent', topicId: 'policy-topic' };
  // What the run snapshots on its first step (`state.binding.executionBinding`).
  const expectedBinding = await getCurrentExecutionBinding(base);
  return { ...base, expectedBinding };
};

it('uses a caller-provided shared topic read instead of querying topics again', async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: 'policy-agent', userId });
  const readTopic = vi.fn(async () => ({
    id: 'policy-topic',
    metadata: { boundDeviceId: 'shared-pc' },
  }));

  const binding = await getCurrentExecutionBinding({
    agentId: 'policy-agent',
    db,
    topic: readTopic as any,
    topicId: 'policy-topic',
    userId,
  });

  expect(readTopic).toHaveBeenCalledTimes(1);
  expect(binding).toEqual({
    agentDeviceId: null,
    executionTarget: null,
    topicDeviceId: 'shared-pc',
  });
});

it('records the execution target in the run binding snapshot', async () => {
  const run = await seedPinned(
    { boundDeviceId: 'pc' },
    { boundDeviceId: 'agent-pc', executionTarget: 'device' },
  );
  expect(run.expectedBinding).toEqual({
    agentDeviceId: 'agent-pc',
    executionTarget: 'device',
    topicDeviceId: 'pc',
  });
});

it('bound device offline -> the run falls back to the cloud sandbox and its calls are not refused', async () => {
  // The reported case: the pin names a device the gateway reports offline, so
  // the run is `device-unrouted` and has no routed device.
  const run = await seedPinned(
    { boundDeviceId: 'offline-pc', deviceBindingPinned: true },
    { executionTarget: 'device' },
  );
  for (const apiName of ['runCommand', 'grepContent', 'writeFile'])
    await expect(
      assertCurrentToolDispatch({
        ...run,
        identifier: 'lobe-local-system',
        apiName,
        expectedDeviceId: undefined,
      }),
    ).resolves.toBeUndefined();
  await expect(
    assertCurrentToolDispatch({ ...run, identifier: 'builtin-skills', apiName: 'runCommand' }),
  ).resolves.toBeUndefined();
});

it('device reconnects or another device is picked -> the binding follows and calls pass', async () => {
  const run = await seedPinned({ boundDeviceId: 'stale-pc' }, { boundDeviceId: 'agent-pc' });
  // A run routed elsewhere by design (`auto` pick / composer pick / mid-run
  // activateDevice) while the topic still carries the stale pin.
  await expect(
    assertCurrentToolDispatch({
      ...run,
      identifier: 'lobe-local-system',
      apiName: 'runCommand',
      expectedDeviceId: 'agent-pc',
    }),
  ).resolves.toBeUndefined();
  // The user moves the conversation to the reconnected device: the NEXT run
  // snapshots the new pin, is routed there, and its calls pass.
  await db
    .update(topics)
    .set({ metadata: { conversationMode: 'agent', boundDeviceId: 'agent-pc' } })
    .where(eq(topics.id, 'policy-topic'));
  const nextRun = { ...run, expectedBinding: await getCurrentExecutionBinding(run) };
  await expect(
    assertCurrentToolDispatch({
      ...nextRun,
      identifier: 'lobe-local-system',
      apiName: 'writeFile',
      expectedDeviceId: 'agent-pc',
    }),
  ).resolves.toBeUndefined();
  // ...while the run that started on the stale pin and is still routed to
  // it is told exactly what moved and what to do.
  await expect(
    assertCurrentToolDispatch({
      ...run,
      identifier: 'lobe-local-system',
      apiName: 'runCommand',
      expectedDeviceId: 'stale-pc',
    }),
  ).rejects.toThrow(/moved from device stale-pc to device agent-pc.*send a new message/s);
});

it('execution turned off mid-run refuses execution but not skill reads', async () => {
  const run = await seedPinned({}, { executionTarget: 'sandbox' });
  await db
    .update(agents)
    .set({ agencyConfig: { executionTarget: 'none' } })
    .where(eq(agents.id, 'policy-agent'));
  await expect(
    assertCurrentToolDispatch({ ...run, identifier: 'lobe-cloud-sandbox', apiName: 'runCommand' }),
  ).rejects.toThrow(/changed from "sandbox" to "none"/);
  await expect(
    assertCurrentToolDispatch({ ...run, identifier: 'builtin-skills', apiName: 'activateSkill' }),
  ).resolves.toBeUndefined();
});

it('an unset target switched to "none" mid-run refuses execution', async () => {
  // No persisted target at run start: the snapshot records `null`, not "unknown".
  const run = await seedPinned({ boundDeviceId: 'pc' });
  expect(run.expectedBinding.executionTarget).toBeNull();
  await db
    .update(agents)
    .set({ agencyConfig: { executionTarget: 'none' } })
    .where(eq(agents.id, 'policy-agent'));
  await expect(
    assertCurrentToolDispatch({
      ...run,
      identifier: 'lobe-local-system',
      apiName: 'runCommand',
      expectedDeviceId: 'pc',
    }),
  ).rejects.toThrow(/from the default to "none"/);
});

it('runs every API of the documents tool that also covers the knowledge bases', async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: 'policy-agent', userId });
  const call = (apiName: string) =>
    assertCurrentToolDispatch({
      agentId: 'policy-agent',
      apiName,
      db,
      identifier: AgentDocumentsIdentifier,
      userId,
    });

  for (const { name } of LibraryManifest.api) await expect(call(name)).resolves.toBeUndefined();
  await expect(call('viewKnowledgeBase')).rejects.toThrow('Tool API is no longer available');
});
