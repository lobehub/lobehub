// @vitest-environment node
import { randomUUID } from 'node:crypto';

import type { LobeChatDatabase } from '@lobechat/database';
import {
  agentOperations,
  agents,
  devices,
  messages,
  topics,
  users,
  workspaces,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, OWN_RUN_CREDENTIALS_RUNTIME } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HeteroOperationJwtClaims } from '@/libs/trpc/utils/internalJwt';
import { HeteroOperationPrincipalError } from '@/server/services/heterogeneousAgent/operationPrincipal';

import {
  decideTopicCredentialRequest,
  dismissTopicCredentialRequest,
  keepRecentRequests,
  listTopicCredentialRequests,
  recordTopicRunCredentials,
  requestTopicCredential,
  TopicCredentialError,
} from './index';

const mock = vi.hoisted(() => ({
  available: vi.fn(),
  lookup: vi.fn(),
  publish: vi.fn(),
  systemInfo: vi.fn(),
}));

vi.mock('@/libs/oidc-provider/access-control', () => ({ assertOIDCUserActive: async () => {} }));
vi.mock('@/database/models/rbac', () => ({
  RbacModel: class {
    hasAnyPermission = async () => true;
  },
}));
vi.mock('@/business/server/managedDevice', () => ({
  managedDeviceProvider: { isAvailable: mock.available },
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { readDeviceSystemInfo: mock.systemInfo },
}));
vi.mock('@/server/services/managedDeviceCredential/market', () => ({
  lookupManagedCredential: mock.lookup,
}));
vi.mock('@/server/modules/AgentRuntime/factory', () => ({
  createStreamEventManager: () => ({ publishStreamEvent: mock.publish }),
}));

let db: LobeChatDatabase;
const owner = `user_${randomUUID()}`;
const stranger = `user_${randomUUID()}`;
const agentId = `agt_${randomUUID()}`;
const otherAgentId = `agt_${randomUUID()}`;
const topicId = `tpc_${randomUUID()}`;
const strangerTopicId = `tpc_${randomUUID()}`;
const operationId = `op_${randomUUID()}`;
const nextOperationId = `op_${randomUUID()}`;
const assistantMessageId = `msg_${randomUUID()}`;
const deviceId = `device_${randomUUID()}`;

const route = { heteroDeviceRoute: { deviceId, heteroType: 'claude-code' } };

const claimsFor = (
  capabilities: HeteroOperationJwtClaims['capabilities'] = ['caller:act', 'vault:request'],
  overrides: Partial<HeteroOperationJwtClaims> = {},
): HeteroOperationJwtClaims => ({
  aud: 'urn:lobehub:hetero-operation',
  capabilities,
  exp: 2,
  iat: 1,
  iss: 'urn:lobehub:internal',
  jti: randomUUID(),
  operation_id: operationId,
  purpose: 'hetero-operation',
  sub: owner,
  ...overrides,
});

const ask = (overrides: Partial<Parameters<typeof requestTopicCredential>[1]> = {}) =>
  requestTopicCredential(db, {
    claims: claimsFor(),
    keys: ['INFRA_CF_ACCESS_CLIENT_ID', 'INFRA_CF_ACCESS_CLIENT_SECRET'],
    reason: 'Log the infra CLI in',
    requestKey: 'req-1',
    ...overrides,
  });

const readTopic = async (id = topicId) =>
  (await db.select().from(topics).where(eq(topics.id, id)))[0];

describe('topic credential cards', () => {
  beforeAll(async () => {
    db = await getTestDB();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    mock.available.mockResolvedValue(true);
    mock.publish.mockResolvedValue(undefined);
    mock.lookup.mockImplementation(async (_user: string, _ws: unknown, key: string) => ({
      id: key.length,
      key,
      type: 'kv-env',
    }));
    await db.insert(users).values([{ id: owner }, { id: stranger }]);
    await db.insert(agents).values([
      { id: agentId, slug: agentId, userId: owner },
      { id: otherAgentId, slug: otherAgentId, userId: owner },
    ]);
    await db.insert(topics).values([
      {
        agentId,
        id: topicId,
        metadata: { runningOperation: { assistantMessageId, operationId } },
        userId: owner,
      },
      { agentId, id: strangerTopicId, userId: stranger },
    ]);
    await db.insert(agentOperations).values({
      agentId,
      id: operationId,
      metadata: route,
      status: 'running',
      topicId,
      userId: owner,
    });
    await db
      .insert(devices)
      .values({ deviceId, identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, userId: owner });
  });

  afterEach(async () => {
    await db
      .delete(agentOperations)
      .where(inArray(agentOperations.id, [operationId, nextOperationId]));
    await db.delete(users).where(inArray(users.id, [owner, stranger]));
  });

  describe('requestTopicCredential', () => {
    it("posts one card in the run's own conversation, under its reply", async () => {
      const result = await ask();

      expect(result).toEqual({
        availability: 'next-run',
        key: 'INFRA_CF_ACCESS_CLIENT_ID',
        keys: ['INFRA_CF_ACCESS_CLIENT_ID', 'INFRA_CF_ACCESS_CLIENT_SECRET'],
        requestId: expect.stringMatching(/^creq_/),
      });
      const [card] = (await readTopic()).metadata!.credentialRequests!;
      expect(card).toMatchObject({
        agentId,
        keys: ['INFRA_CF_ACCESS_CLIENT_ID', 'INFRA_CF_ACCESS_CLIENT_SECRET'],
        messageId: assistantMessageId,
        operationId,
        reason: 'Log the infra CLI in',
        requesterId: owner,
        status: 'pending',
      });
      // The client following the run fetches it now.
      expect(mock.publish).toHaveBeenCalledWith(operationId, {
        data: { credentialRequest: true, messageId: assistantMessageId },
        stepIndex: 0,
        type: 'notify_update',
      });
      // Other metadata of the topic is left alone.
      expect((await readTopic()).metadata!.runningOperation).toEqual({
        assistantMessageId,
        operationId,
      });
    });

    it('answers a repeat of the same request with the card already posted', async () => {
      const first = await ask();
      mock.publish.mockClear();
      const again = await ask();

      expect(again.requestId).toBe(first.requestId);
      expect((await readTopic()).metadata!.credentialRequests).toHaveLength(1);
      expect(mock.publish).not.toHaveBeenCalled();
    });

    it('still refuses a token without vault:request with a 403', async () => {
      const refused = await ask({ claims: claimsFor(['caller:act', 'hetero:ingest']) }).catch(
        (error) => error,
      );

      expect(refused).toBeInstanceOf(HeteroOperationPrincipalError);
      expect(refused).toMatchObject({
        message: 'Operation token does not grant this request',
        status: 403,
      });
      expect((await readTopic()).metadata!.credentialRequests).toBeUndefined();
    });

    it("refuses a token for another person's run", async () => {
      const refused = await ask({ claims: claimsFor(undefined, { sub: stranger }) }).catch(
        (error) => error,
      );

      expect(refused).toMatchObject({ status: 403 });
    });

    it.each([
      ['a Channel conversation', { trigger: 'channel' }],
      ['a bot conversation', { metadata: { bot: { platform: 'slack' } as any } }],
      ['a share visitor conversation', { senderId: stranger }],
    ])('refuses to post in %s', async (_, patch) => {
      await db.update(topics).set(patch).where(eq(topics.id, topicId));

      await expect(ask()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('refuses a sub-agent run, and a run no cloud computer can hand keys to', async () => {
      await db
        .update(agentOperations)
        .set({ parentOperationId: 'op_parent' })
        .where(eq(agentOperations.id, operationId));
      await expect(ask()).rejects.toMatchObject({ code: 'FORBIDDEN' });

      await db
        .update(agentOperations)
        .set({ metadata: {}, parentOperationId: null })
        .where(eq(agentOperations.id, operationId));
      await expect(ask()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });

      await db
        .update(agentOperations)
        .set({ metadata: route })
        .where(eq(agentOperations.id, operationId));
      mock.available.mockResolvedValue(false);
      await expect(ask()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    });

    it("asks on the person's own computer once its LobeHub app can receive the keys", async () => {
      await db
        .update(devices)
        .set({ identitySource: 'machine-id' })
        .where(eq(devices.deviceId, deviceId));

      mock.systemInfo.mockResolvedValue({ ok: true, systemInfo: { supportedAgentRuntimes: [] } });
      await expect(ask()).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
        message: expect.stringContaining('too old'),
      });

      mock.systemInfo.mockResolvedValue({
        ok: true,
        systemInfo: { supportedAgentRuntimes: [OWN_RUN_CREDENTIALS_RUNTIME] },
      });
      await expect(ask()).resolves.toMatchObject({ requestId: expect.any(String) });
    });

    it('never asks on a computer another member connected', async () => {
      const workspaceId = randomUUID();
      const sharedDeviceId = `device_${randomUUID()}`;
      await db
        .insert(workspaces)
        .values({ id: workspaceId, name: 'Team', primaryOwnerId: owner, slug: workspaceId });
      await db.insert(devices).values({
        deviceId: sharedDeviceId,
        identitySource: 'machine-id',
        userId: stranger,
        visibility: 'public',
        workspaceId,
      });
      await db
        .update(agentOperations)
        .set({
          metadata: {
            heteroDeviceRoute: {
              deviceId: sharedDeviceId,
              deviceWorkspaceId: workspaceId,
              heteroType: 'claude-code',
            },
          },
        })
        .where(eq(agentOperations.id, operationId));

      await expect(ask()).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
      expect(mock.systemInfo).not.toHaveBeenCalled();
    });

    it('rejects names that are not credential variables', async () => {
      await expect(ask({ keys: ['PATH'] })).rejects.toBeInstanceOf(TopicCredentialError);
    });
  });

  describe('answering a card', () => {
    const scope = { topicId, userId: owner };

    it('shows the card only to the person it asked', async () => {
      await ask();

      expect((await listTopicCredentialRequests(db, scope)).requests).toHaveLength(1);
      expect(
        (await listTopicCredentialRequests(db, { topicId, userId: stranger })).requests,
      ).toEqual([]);
    });

    it('never lets someone else allow it, and needs every key saved first', async () => {
      const { requestId } = await ask();

      await expect(
        decideTopicCredentialRequest(db, { allow: true, requestId, topicId, userId: stranger }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });

      mock.lookup.mockResolvedValueOnce(null);
      await expect(
        decideTopicCredentialRequest(db, { ...scope, allow: true, requestId }),
      ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
      expect((await readTopic()).metadata!.credentialAllowances).toBeUndefined();
    });

    it("allows the keys for the agent that asked, from the requester's own vault", async () => {
      const { requestId } = await ask();

      const state = await decideTopicCredentialRequest(db, { ...scope, allow: true, requestId });

      expect(state.allowed).toEqual({
        [agentId]: ['INFRA_CF_ACCESS_CLIENT_ID', 'INFRA_CF_ACCESS_CLIENT_SECRET'],
      });
      expect(mock.lookup).toHaveBeenCalledWith(owner, undefined, 'INFRA_CF_ACCESS_CLIENT_ID', {
        includePrivate: true,
      });
      const metadata = (await readTopic()).metadata!;
      expect(metadata.credentialRequests![0].status).toBe('allowed');
      expect(metadata.credentialAllowances![agentId].INFRA_CF_ACCESS_CLIENT_ID).toMatchObject({
        credentialId: 'INFRA_CF_ACCESS_CLIENT_ID'.length,
        requestId,
        userId: owner,
      });

      // Taking it back ends the allowance; closing an allowed card is refused until then.
      await expect(
        dismissTopicCredentialRequest(db, { ...scope, dismiss: true, requestId }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      const revoked = await decideTopicCredentialRequest(db, { ...scope, allow: false, requestId });
      expect(revoked.allowed).toEqual({});
      expect(revoked.requests[0].status).toBe('revoked');
    });
  });

  describe('taking keys back', () => {
    it('takes back every allowed card sharing a key, so no key stays allowed without one', async () => {
      const both = await ask({ keys: ['GITHUB_TOKEN', 'OPENAI_API_KEY'], requestKey: 'a' });
      const github = await ask({ keys: ['GITHUB_TOKEN'], requestKey: 'b' });
      const openai = await ask({ keys: ['OPENAI_API_KEY'], requestKey: 'c' });
      const unrelated = await ask({ keys: ['NPM_TOKEN'], requestKey: 'd' });
      for (const { requestId } of [both, github, openai, unrelated])
        await decideTopicCredentialRequest(db, { allow: true, requestId, topicId, userId: owner });

      const state = await decideTopicCredentialRequest(db, {
        allow: false,
        requestId: github.requestId,
        topicId,
        userId: owner,
      });

      expect(state.allowed).toEqual({ [agentId]: ['NPM_TOKEN'] });
      expect(
        Object.fromEntries(state.requests.map((card) => [card.requestKey, card.status])),
      ).toEqual({ a: 'revoked', b: 'revoked', c: 'revoked', d: 'allowed' });
    });
  });

  describe('recordTopicRunCredentials', () => {
    const startRun = async (patch: Partial<typeof agentOperations.$inferInsert> = {}) => {
      await db.insert(agentOperations).values({
        agentId,
        id: nextOperationId,
        status: 'running',
        topicId,
        userId: owner,
        ...patch,
      });
      return recordTopicRunCredentials(db, {
        operationId: nextOperationId,
        topic: await readTopic(),
        userId: owner,
      });
    };
    const runMetadata = async () =>
      (
        await db
          .select({ metadata: agentOperations.metadata })
          .from(agentOperations)
          .where(eq(agentOperations.id, nextOperationId))
      )[0].metadata;

    beforeEach(async () => {
      await db.insert(messages).values({
        id: assistantMessageId,
        role: 'assistant',
        topicId,
        userId: owner,
      });
      const { requestId } = await ask();
      await decideTopicCredentialRequest(db, { allow: true, requestId, topicId, userId: owner });
    });

    it('stops giving the keys once the reply holding the card is deleted, until it is restored', async () => {
      await db
        .update(messages)
        .set({ deletedAt: new Date(), isDeleted: true })
        .where(eq(messages.id, assistantMessageId));
      expect(await startRun()).toEqual([]);
      await db.delete(agentOperations).where(eq(agentOperations.id, nextOperationId));

      await db
        .update(messages)
        .set({ deletedAt: null, isDeleted: null })
        .where(eq(messages.id, assistantMessageId));
      expect(await startRun()).toHaveLength(2);
    });

    it('gives nothing for a key whose card is no longer allowed', async () => {
      const topic = await readTopic();
      const metadata = {
        ...topic.metadata,
        credentialRequests: topic.metadata!.credentialRequests!.map((card) => ({
          ...card,
          status: 'dismissed' as const,
        })),
      };
      await db.update(topics).set({ metadata }).where(eq(topics.id, topicId));

      expect(await startRun()).toEqual([]);
    });

    it('gives the next run of the agent that asked the keys, in this conversation', async () => {
      expect(await startRun()).toEqual([
        'INFRA_CF_ACCESS_CLIENT_ID',
        'INFRA_CF_ACCESS_CLIENT_SECRET',
      ]);
      expect(await runMetadata()).toMatchObject({
        attachedCredentials: ['INFRA_CF_ACCESS_CLIENT_ID', 'INFRA_CF_ACCESS_CLIENT_SECRET'],
        topicCredentialRun: true,
      });
    });

    it('gives nothing to another agent, a sub-agent or a key its settings switch off', async () => {
      expect(await startRun({ agentId: otherAgentId })).toEqual([]);
      await db.delete(agentOperations).where(eq(agentOperations.id, nextOperationId));

      expect(await startRun({ parentOperationId: operationId })).toEqual([]);
      await db.delete(agentOperations).where(eq(agentOperations.id, nextOperationId));

      await db.insert(agentOperations).values({
        agentId,
        id: nextOperationId,
        status: 'running',
        topicId,
        userId: owner,
      });
      expect(
        await recordTopicRunCredentials(db, {
          disabledKeys: ['INFRA_CF_ACCESS_CLIENT_SECRET'],
          operationId: nextOperationId,
          topic: await readTopic(),
          userId: owner,
        }),
      ).toEqual(['INFRA_CF_ACCESS_CLIENT_ID']);
    });

    it('gives nothing in a conversation whose allowances were copied from another one', async () => {
      const copy = await readTopic();
      expect(
        await recordTopicRunCredentials(db, {
          operationId: nextOperationId,
          topic: { ...copy, id: `tpc_${randomUUID()}` },
          userId: owner,
        }),
      ).toEqual([]);
    });

    it("never gives another person's run the keys, even in a conversation holding them", async () => {
      await db.insert(agentOperations).values({
        agentId,
        id: nextOperationId,
        status: 'running',
        topicId,
        userId: stranger,
      });

      expect(
        await recordTopicRunCredentials(db, {
          operationId: nextOperationId,
          topic: await readTopic(),
          userId: stranger,
        }),
      ).toEqual([]);
      // Nor a run of theirs pointed at the owner's allowances from their own topic.
      expect(
        await recordTopicRunCredentials(db, {
          operationId: nextOperationId,
          topic: { ...(await readTopic(strangerTopicId)), metadata: (await readTopic()).metadata },
          userId: stranger,
        }),
      ).toEqual([]);
    });
  });

  describe('keepRecentRequests', () => {
    const cards = (statuses: string[]) =>
      statuses.map(
        (status, index) =>
          ({ id: `creq_${index}`, status }) as unknown as Parameters<
            typeof keepRecentRequests
          >[0][number],
      );

    it('drops closed cards first, then the oldest unanswered, never an allowed one', () => {
      const requests = cards([
        'allowed',
        ...Array.from({ length: 9 }, () => 'pending'),
        'revoked',
        ...Array.from({ length: 9 }, () => 'allowed'),
        'dismissed',
        'pending',
      ]);
      const kept = keepRecentRequests(requests);

      expect(kept).toHaveLength(20);
      expect(kept.filter((card) => card.status === 'allowed')).toHaveLength(10);
      expect(kept.map((card) => card.id)).not.toContain('creq_10');
      expect(kept.map((card) => card.id)).not.toContain('creq_20');
      // The new card is kept.
      expect(kept.at(-1)!.id).toBe('creq_21');
    });

    it('keeps every allowed card even past the cap, so its keys can always be taken back', () => {
      const requests = cards([...Array.from({ length: 21 }, () => 'allowed'), 'pending']);

      expect(keepRecentRequests(requests)).toHaveLength(22);
    });
  });
});
