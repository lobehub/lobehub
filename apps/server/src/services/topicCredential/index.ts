import {
  type ChatTopicMetadata,
  isManagedCloudDevice,
  MAX_TOPIC_CREDENTIAL_KEYS,
  MAX_TOPIC_CREDENTIAL_REQUESTS,
  OWN_RUN_CREDENTIALS_RUNTIME,
  type TopicCredentialAllowances,
  type TopicCredentialRequest,
  type TopicCredentialRequestResult,
} from '@lobechat/types';
import { and, eq, inArray, sql } from 'drizzle-orm';
import pMap from 'p-map';

import { managedDeviceProvider } from '@/business/server/managedDevice';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { DeviceModel } from '@/database/models/device';
import { agentOperations, messages, topics } from '@/database/schemas';
import type { LobeChatDatabase, Transaction } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import { CHANNEL_TOPIC_TRIGGER } from '@/database/utils/topicVisibility';
import type { HeteroOperationJwtClaims } from '@/libs/trpc/utils/internalJwt';
import { createStreamEventManager } from '@/server/modules/AgentRuntime/factory';
import { probeAgentRunRuntimes } from '@/server/services/aiAgent/pipeline/codexDeviceRuntime';
import { readHeteroDeviceRoute } from '@/server/services/aiAgent/pipeline/heteroDispatch/deviceRoute';
import { deviceGateway } from '@/server/services/deviceGateway';
import { resolveActiveHeteroOperationPrincipal } from '@/server/services/heterogeneousAgent/operationPrincipal';
import { lookupManagedCredential } from '@/server/services/managedDeviceCredential/market';
import {
  ATTACHED_CREDENTIALS_FIELD,
  isManagedCredentialEnvName,
  TOPIC_CREDENTIAL_RUN_FIELD,
} from '@/server/services/managedDeviceCredential/policy';

// One per process, so a card does not open a new Redis connection.
let _streamManager: ReturnType<typeof createStreamEventManager> | undefined;
const streamManager = () => (_streamManager ??= createStreamEventManager());

export type TopicCredentialErrorCode =
  'BAD_REQUEST' | 'CONFLICT' | 'FORBIDDEN' | 'NOT_FOUND' | 'PRECONDITION_FAILED';

export class TopicCredentialError extends Error {
  constructor(
    message: string,
    readonly code: TopicCredentialErrorCode,
  ) {
    super(message);
    this.name = 'TopicCredentialError';
  }
}

type TopicRow = Pick<
  typeof topics.$inferSelect,
  'agentId' | 'id' | 'metadata' | 'senderId' | 'trigger' | 'userId' | 'workspaceId'
>;

const topicColumns = {
  agentId: topics.agentId,
  id: topics.id,
  metadata: topics.metadata,
  senderId: topics.senderId,
  trigger: topics.trigger,
  userId: topics.userId,
  workspaceId: topics.workspaceId,
};

/**
 * A conversation of the person's own: theirs, in the run's workspace, and none of a Channel, a
 * bot or a share visitor, where other people write and the Channel's own card applies.
 */
const isOwnOrdinaryTopic = (
  topic: TopicRow | undefined,
  userId: string,
  workspaceId: string | null | undefined,
): topic is TopicRow =>
  !!topic &&
  topic.userId === userId &&
  (topic.workspaceId ?? null) === (workspaceId ?? null) &&
  !topic.senderId &&
  topic.trigger !== CHANNEL_TOPIC_TRIGGER &&
  !topic.metadata?.bot &&
  !topic.metadata?.botCreator;

/** Lock the topic row: every card and allowance write is a read-modify-write of its metadata. */
const lockTopic = async (tx: Transaction, topicId: string): Promise<TopicRow | undefined> => {
  const [row] = await tx
    .select(topicColumns)
    .from(topics)
    .where(eq(topics.id, topicId))
    .for('update');
  return row;
};

/**
 * Writes only these keys of the topic's metadata, in place. Every other writer merges its own
 * keys, so neither drops the other's.
 */
const writeTopicCredentialMetadata = (
  tx: Transaction,
  topicId: string,
  patch: Pick<ChatTopicMetadata, 'credentialAllowances' | 'credentialRequests'>,
) =>
  tx
    .update(topics)
    .set({
      metadata: sql`coalesce(${topics.metadata}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
    })
    .where(eq(topics.id, topicId));

/**
 * The cards to keep once the newest (last) is added: at most the cap, dropping the oldest closed
 * or taken-back cards first, then the oldest unanswered ones. An allowed card is never dropped:
 * it is where the person takes its keys back, and its allowance outlives any cap. Nor is the card
 * just posted.
 */
export const keepRecentRequests = (requests: TopicCredentialRequest[]) => {
  let overflow = requests.length - MAX_TOPIC_CREDENTIAL_REQUESTS;
  if (overflow <= 0) return requests;
  const older = requests.slice(0, -1);
  const dropped = new Set<string>();
  for (const droppable of [['dismissed', 'revoked'], ['pending']])
    for (const request of older) {
      if (overflow <= 0) break;
      if (!droppable.includes(request.status)) continue;
      dropped.add(request.id);
      overflow -= 1;
    }
  return requests.filter((request) => !dropped.has(request.id));
};

export const normalizeCredentialKeys = (input: { key?: string; keys?: string[] }) => {
  const keys = [
    ...new Set([input.key, ...(input.keys ?? [])].map((key) => key?.trim()).filter(Boolean)),
  ] as string[];
  if (!keys.length)
    throw new TopicCredentialError(
      'Name at least one credential, for example GITHUB_TOKEN',
      'BAD_REQUEST',
    );
  if (keys.length > MAX_TOPIC_CREDENTIAL_KEYS)
    throw new TopicCredentialError(
      `Ask for at most ${MAX_TOPIC_CREDENTIAL_KEYS} credentials on one card`,
      'BAD_REQUEST',
    );
  const invalid = keys.find((key) => !isManagedCredentialEnvName(key));
  if (invalid !== undefined)
    throw new TopicCredentialError(
      `${invalid} is not a credential name. Name each credential after the environment variable you need, in capitals and ending in KEY, TOKEN, SECRET or PASSWORD, for example GITHUB_TOKEN`,
      'BAD_REQUEST',
    );
  return keys;
};

const NOT_DELIVERABLE =
  'Saved keys reach only an agent running on a LobeHub cloud computer or on a computer the person connected themselves, and this run is on neither, so a card would give it nothing. Tell the person which key is missing and what it is for; never ask them to paste it into the chat.';

const OUTDATED_COMPUTER =
  'The LobeHub app or CLI on this computer is too old to receive saved keys, so a card would give this run nothing. Tell the person to update it, and which key is missing and what it is for; never ask them to paste it into the chat.';

/**
 * Whether the keys a card allows could ever reach this run's agent: only a managed cloud computer,
 * or one the person connected themselves, redeems a run's credentials
 * (`managedDeviceCredential/run.ts`), so a card anywhere else would be allowed for nothing.
 */
const assertDeliverable = async (
  db: LobeChatDatabase,
  userId: string,
  metadata: Record<string, unknown> | null | undefined,
) => {
  const route = readHeteroDeviceRoute(metadata);
  if (!route) throw new TopicCredentialError(NOT_DELIVERABLE, 'PRECONDITION_FAILED');
  const devices = new DeviceModel(db, userId, route.deviceWorkspaceId);
  const device = route.deviceWorkspaceId
    ? await devices.findWorkspaceDeviceById(route.deviceId)
    : await devices.findPersonalByDeviceId(route.deviceId);
  if (device && isManagedCloudDevice(device) && (await managedDeviceProvider.isAvailable())) return;
  if (!device || isManagedCloudDevice(device) || device.userId !== userId)
    throw new TopicCredentialError(NOT_DELIVERABLE, 'PRECONDITION_FAILED');

  const { runtimes } = await probeAgentRunRuntimes((clientKinds) =>
    deviceGateway.readDeviceSystemInfo(userId, route.deviceId, route.deviceWorkspaceId, {
      clientKinds,
    }),
  );
  if (!runtimes?.includes(OWN_RUN_CREDENTIALS_RUNTIME))
    throw new TopicCredentialError(OUTDATED_COMPUTER, 'PRECONDITION_FAILED');
};

/**
 * The assistant message the card is drawn under: the one the agent names when it is this run's
 * own reply in this conversation, otherwise the run's reply on the topic's running marker.
 */
const resolveCardMessageId = async (
  db: LobeChatDatabase,
  run: { operationId: string; topic: TopicRow; userId: string },
  named?: string,
) => {
  if (named) {
    const [row] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.id, named),
          eq(messages.topicId, run.topic.id),
          eq(messages.userId, run.userId),
          eq(messages.role, 'assistant'),
        ),
      )
      .limit(1);
    if (row) return row.id;
  }
  const marker = run.topic.metadata?.runningOperation;
  if (marker?.operationId === run.operationId) return marker.assistantMessageId;
  return marker?.childOperations?.find((entry) => entry.operationId === run.operationId)
    ?.assistantMessageId;
};

export interface RequestTopicCredentialInput {
  claims: HeteroOperationJwtClaims;
  key?: string;
  keys?: string[];
  /** The run's reply the card goes under (`LOBEHUB_ASSISTANT_MESSAGE_ID`); checked, never trusted. */
  messageId?: string;
  reason?: string;
  requestKey: string;
}

/**
 * A run's agent asks the person who started it for keys, on a card in that run's own
 * conversation (`lh vault request`). Only a run token carrying `vault:request` reaches here, and
 * the run must be the top-level run of an ordinary conversation of that person's: the card is
 * theirs to answer, and only this agent's later runs there get what they allow. Repeating the
 * same `requestKey` from the same run returns the card already posted.
 */
export const requestTopicCredential = async (
  db: LobeChatDatabase,
  input: RequestTopicCredentialInput,
): Promise<TopicCredentialRequestResult> => {
  const principal = await resolveActiveHeteroOperationPrincipal({
    capability: 'vault:request',
    claims: input.claims,
    db,
    operationId: input.claims.operation_id,
  });
  const keys = normalizeCredentialKeys(input);
  const reason = input.reason?.trim().slice(0, 280) || undefined;

  const [operation] = await db
    .select({
      agentId: agentOperations.agentId,
      metadata: agentOperations.metadata,
      parentOperationId: agentOperations.parentOperationId,
      topicId: agentOperations.topicId,
    })
    .from(agentOperations)
    .where(eq(agentOperations.id, principal.operationId))
    .limit(1);
  if (!operation?.topicId || !operation.agentId)
    throw new TopicCredentialError('This run has no conversation to post a card in', 'CONFLICT');
  if (operation.parentOperationId)
    throw new TopicCredentialError(
      'Only the run the person started can ask them for keys, not a sub-agent run',
      'FORBIDDEN',
    );
  await assertDeliverable(db, principal.userId, operation.metadata);

  const { agentId, topicId } = operation;
  const [current] = await db.select(topicColumns).from(topics).where(eq(topics.id, topicId));
  if (!isOwnOrdinaryTopic(current, principal.userId, principal.workspaceId))
    throw new TopicCredentialError(
      "This run's conversation is not one of the person's own, so it cannot hold a credential card",
      'FORBIDDEN',
    );
  const messageId = await resolveCardMessageId(
    db,
    { operationId: principal.operationId, topic: current, userId: principal.userId },
    input.messageId,
  );

  let created = false;
  const request = await db.transaction(async (tx) => {
    const topic = await lockTopic(tx, topicId);
    if (!isOwnOrdinaryTopic(topic, principal.userId, principal.workspaceId))
      throw new TopicCredentialError('Conversation not found', 'NOT_FOUND');
    const requests = topic.metadata?.credentialRequests ?? [];
    const posted = requests.find(
      (item) => item.operationId === principal.operationId && item.requestKey === input.requestKey,
    );
    if (posted) return posted;
    const next: TopicCredentialRequest = {
      agentId,
      createdAt: new Date().toISOString(),
      id: `creq_${crypto.randomUUID()}`,
      keys,
      ...(messageId && { messageId }),
      operationId: principal.operationId,
      ...(reason && { reason }),
      requestKey: input.requestKey,
      requesterId: principal.userId,
      status: 'pending',
    };
    await writeTopicCredentialMetadata(tx, topicId, {
      credentialRequests: keepRecentRequests([...requests, next]),
    });
    created = true;
    return next;
  });
  // The person's client is following this run: tell it to fetch the card now, not when the run ends.
  if (created)
    await streamManager()
      .publishStreamEvent(principal.operationId, {
        data: { credentialRequest: true, messageId: request.messageId },
        stepIndex: 0,
        type: 'notify_update',
      })
      .catch(() => {});

  return {
    availability: 'next-run',
    key: request.keys[0],
    keys: request.keys,
    requestId: request.id,
  };
};

/** What the person who started a conversation's runs sees of its credential cards. */
export interface TopicCredentialState {
  /** Allowed keys by agent id. */
  allowed: Record<string, string[]>;
  /** The cards they were asked on; never anyone else's. */
  requests: TopicCredentialRequest[];
}

/** Their own topic, or nothing: a workspace member viewing it sees no card. */
const readOwnTopic = async (
  db: LobeChatDatabase,
  scope: { topicId: string; userId: string; workspaceId?: string | null },
) => {
  const [topic] = await db
    .select(topicColumns)
    .from(topics)
    .where(and(eq(topics.id, scope.topicId), eq(topics.userId, scope.userId)))
    .limit(1);
  return isOwnOrdinaryTopic(topic, scope.userId, scope.workspaceId) ? topic : undefined;
};

const stateOf = (topic: TopicRow | undefined, userId: string): TopicCredentialState => {
  if (!topic) return { allowed: {}, requests: [] };
  const allowances = topic.metadata?.credentialAllowances ?? {};
  return {
    allowed: Object.fromEntries(
      Object.entries(allowances).map(([agentId, keys]) => [
        agentId,
        Object.entries(keys)
          .filter(([, allowance]) => allowance.userId === userId && allowance.topicId === topic.id)
          .map(([key]) => key),
      ]),
    ),
    requests: (topic.metadata?.credentialRequests ?? []).filter(
      (request) => request.requesterId === userId,
    ),
  };
};

export const listTopicCredentialRequests = async (
  db: LobeChatDatabase,
  scope: { topicId: string; userId: string; workspaceId?: string | null },
): Promise<TopicCredentialState> => stateOf(await readOwnTopic(db, scope), scope.userId);

/** The card, under lock, and only for the person it asked. */
const lockOwnRequest = async (
  tx: Transaction,
  scope: { requestId: string; topicId: string; userId: string; workspaceId?: string | null },
) => {
  const topic = await lockTopic(tx, scope.topicId);
  if (!isOwnOrdinaryTopic(topic, scope.userId, scope.workspaceId))
    throw new TopicCredentialError('Credential request not found', 'NOT_FOUND');
  const requests = topic.metadata?.credentialRequests ?? [];
  const request = requests.find((item) => item.id === scope.requestId);
  if (!request) throw new TopicCredentialError('Credential request not found', 'NOT_FOUND');
  if (request.requesterId !== scope.userId)
    throw new TopicCredentialError('Only the person the agent asked can answer this', 'FORBIDDEN');
  return { request, requests, topic };
};

/**
 * Each key's vault entry for the requester in the conversation's workspace, the keys it does not
 * hold for them there, and the keys it could not be asked about now. Outside the topic lock.
 */
const resolveOwnCredentials = async (
  keys: string[],
  userId: string,
  workspaceId: string | null | undefined,
) => {
  const found = await pMap(
    keys,
    async (key) => {
      try {
        const credential = await lookupManagedCredential(userId, workspaceId ?? undefined, key, {
          includePrivate: true,
        });
        return { id: credential?.id, key, known: true };
      } catch {
        return { id: undefined, key, known: false };
      }
    },
    { concurrency: 5 },
  );
  return {
    credentialIds: Object.fromEntries(
      found.flatMap(({ id, key }) => (typeof id === 'number' ? [[key, id] as const] : [])),
    ) as Record<string, number>,
    unknown: found.filter(({ known }) => !known).map(({ key }) => key),
    unsaved: found.filter(({ id, known }) => known && id === undefined).map(({ key }) => key),
  };
};

export interface DecideTopicCredentialInput {
  allow: boolean;
  requestId: string;
  topicId: string;
  userId: string;
  workspaceId?: string | null;
}

/**
 * The person a card asked lets the agent that asked use those keys in this conversation, from its
 * next run here until they take it back; or takes it back. Every key must already be saved in
 * their vault in the conversation's workspace, which is where the run reads it.
 *
 * Taking it back ends every allowance of those keys for that agent here, whichever card gave it.
 */
export const decideTopicCredentialRequest = async (
  db: LobeChatDatabase,
  input: DecideTopicCredentialInput,
): Promise<TopicCredentialState> => {
  const { allow, userId } = input;
  let credentialIds: Record<string, number> = {};
  if (allow) {
    const topic = await readOwnTopic(db, input);
    const request = topic?.metadata?.credentialRequests?.find(
      (item) => item.id === input.requestId,
    );
    if (!topic || !request || request.requesterId !== userId)
      throw new TopicCredentialError('Credential request not found', 'NOT_FOUND');
    const own = await resolveOwnCredentials(request.keys, userId, topic.workspaceId);
    if (own.unsaved.length)
      throw new TopicCredentialError(
        `Save ${own.unsaved.join(', ')} to your vault${topic.workspaceId ? ' in this workspace' : ''} before allowing it`,
        'PRECONDITION_FAILED',
      );
    if (own.unknown.length)
      throw new Error(`Could not check ${own.unknown.join(', ')} in your vault; try again`);
    credentialIds = own.credentialIds;
  }

  return db.transaction(async (tx) => {
    const { request, requests, topic } = await lockOwnRequest(tx, input);
    const now = new Date().toISOString();
    const allowances: TopicCredentialAllowances = { ...topic.metadata?.credentialAllowances };
    const forAgent = { ...allowances[request.agentId] };
    let nextRequests: TopicCredentialRequest[];
    if (allow) {
      const missing = request.keys.find((key) => !credentialIds[key]);
      if (missing)
        throw new TopicCredentialError(
          `Save ${missing} to your vault before allowing it`,
          'PRECONDITION_FAILED',
        );
      for (const key of request.keys)
        forAgent[key] = {
          allowedAt: now,
          credentialId: credentialIds[key],
          requestId: request.id,
          topicId: topic.id,
          userId,
        };
      nextRequests = requests.map((item) =>
        item.id === request.id ? { ...item, status: 'allowed', updatedAt: now } : item,
      );
    } else {
      // Taking a card back ends its keys, and every allowed card of this agent sharing one of
      // them is taken back whole, transitively: no card is left showing "allowed" for a key that
      // is gone, and no key stays allowed without a card that can take it back.
      const revoked = new Set([request.id]);
      const ended = new Set(request.keys);
      for (let grew = true; grew;) {
        grew = false;
        for (const item of requests)
          if (
            item.agentId === request.agentId &&
            item.status === 'allowed' &&
            !revoked.has(item.id) &&
            item.keys.some((key) => ended.has(key))
          ) {
            revoked.add(item.id);
            for (const key of item.keys) ended.add(key);
            grew = true;
          }
      }
      for (const key of ended) delete forAgent[key];
      nextRequests = requests.map((item) =>
        revoked.has(item.id) ? { ...item, status: 'revoked', updatedAt: now } : item,
      );
    }
    if (Object.keys(forAgent).length) allowances[request.agentId] = forAgent;
    else delete allowances[request.agentId];
    await writeTopicCredentialMetadata(tx, topic.id, {
      credentialAllowances: allowances,
      credentialRequests: nextRequests,
    });
    return stateOf(
      {
        ...topic,
        metadata: {
          ...topic.metadata,
          credentialAllowances: allowances,
          credentialRequests: nextRequests,
        },
      },
      userId,
    );
  });
};

/** The person a card asked closes it without answering, or opens it again. */
export const dismissTopicCredentialRequest = async (
  db: LobeChatDatabase,
  input: Omit<DecideTopicCredentialInput, 'allow'> & { dismiss: boolean },
): Promise<TopicCredentialState> =>
  db.transaction(async (tx) => {
    const { request, requests, topic } = await lockOwnRequest(tx, input);
    if (request.status === 'allowed')
      throw new TopicCredentialError('Take the keys back before closing this card', 'CONFLICT');
    const now = new Date().toISOString();
    const nextRequests = requests.map((item) =>
      item.id === request.id
        ? {
            ...item,
            status: input.dismiss ? ('dismissed' as const) : ('pending' as const),
            updatedAt: now,
          }
        : item,
    );
    await writeTopicCredentialMetadata(tx, topic.id, { credentialRequests: nextRequests });
    return stateOf(
      { ...topic, metadata: { ...topic.metadata, credentialRequests: nextRequests } },
      input.userId,
    );
  });

/**
 * The keys the person allowed this agent in this conversation, for a run of theirs about to start
 * here. Only a run that may ask for keys (`vault:request`: the person's own turn in their own
 * ordinary conversation) carries them, and only from the person's own allowances.
 */
export const topicAllowedCredentialKeys = (
  topic:
    | Pick<TopicRow, 'id' | 'metadata' | 'senderId' | 'trigger' | 'userId' | 'workspaceId'>
    | undefined,
  run: { agentId?: string | null; userId: string; workspaceId?: string | null },
): string[] => {
  if (!run.agentId || !topic) return [];
  if (!isOwnOrdinaryTopic({ ...topic, agentId: null }, run.userId, run.workspaceId)) return [];
  const forAgent = topic.metadata?.credentialAllowances?.[run.agentId] ?? {};
  const allowedCards = new Set(
    (topic.metadata?.credentialRequests ?? [])
      .filter((card) => card.status === 'allowed' && card.agentId === run.agentId && card.messageId)
      .map((card) => card.id),
  );
  // An allowance is this conversation's own: one copied along with the metadata of a duplicated
  // or forked topic names the topic it was given in, and gives nothing here. And it counts only
  // while its card does, which is where the person takes it back.
  return Object.entries(forAgent)
    .filter(
      ([key, allowance]) =>
        allowance.userId === run.userId &&
        allowance.topicId === topic.id &&
        allowedCards.has(allowance.requestId) &&
        isManagedCredentialEnvName(key),
    )
    .map(([key]) => key);
};

/**
 * Records on a run about to start the keys its requester allowed its agent on a card in this
 * conversation, so the computer it lands on redeems them into its environment
 * (`issueRunCredentialTicket`). Only for a run that may itself ask (`vault:request`); a key the
 * agent's settings switch off is left out. Never throws: a failure only leaves the run without
 * them.
 */
export const recordTopicRunCredentials = async (
  db: LobeChatDatabase,
  run: {
    disabledKeys?: string[];
    operationId: string;
    topic: Parameters<typeof topicAllowedCredentialKeys>[0];
    userId: string;
    workspaceId?: string | null;
  },
): Promise<string[]> => {
  if (!run.topic?.metadata?.credentialAllowances) return [];
  try {
    const [operation] = await db
      .select({
        agentId: agentOperations.agentId,
        parentOperationId: agentOperations.parentOperationId,
      })
      .from(agentOperations)
      .where(and(eq(agentOperations.id, run.operationId), eq(agentOperations.userId, run.userId)))
      .limit(1);
    if (!operation || operation.parentOperationId) return [];
    const allowed = topicAllowedCredentialKeys(run.topic, {
      agentId: operation.agentId,
      userId: run.userId,
      workspaceId: run.workspaceId,
    }).filter((key) => !run.disabledKeys?.includes(key));
    if (!allowed.length) return [];
    // A card is drawn under its reply: once the person deletes that reply, the card and its
    // "Take back" are gone, so its keys stop reaching runs too (and come back with the reply).
    const cards = new Map(
      (run.topic.metadata.credentialRequests ?? []).map((card) => [card.id, card.messageId]),
    );
    const replyOf = (key: string) =>
      cards.get(run.topic!.metadata!.credentialAllowances![operation.agentId!][key].requestId);
    const replies = [...new Set(allowed.map(replyOf).filter(Boolean))] as string[];
    const live = new Set(
      (
        await db
          .select({ id: messages.id })
          .from(messages)
          .where(
            and(
              inArray(messages.id, replies),
              eq(messages.topicId, run.topic.id),
              notTrashed(messages.isDeleted),
            ),
          )
      ).map((row) => row.id),
    );
    const keys = allowed.filter((key) => live.has(replyOf(key)!));
    if (!keys.length) return [];
    await new AgentOperationModel(db, run.userId, run.workspaceId ?? undefined).mergeMetadata(
      run.operationId,
      { [ATTACHED_CREDENTIALS_FIELD]: keys, [TOPIC_CREDENTIAL_RUN_FIELD]: true },
    );
    return keys;
  } catch {
    return [];
  }
};
