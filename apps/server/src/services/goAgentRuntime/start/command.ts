import { randomBytes } from 'node:crypto';

import { goOperationId } from '@lobechat/const/operationId';
import { and, eq, sql } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { idGenerator } from '@/database/utils/idGenerator';
import { endsWithGoDigest } from '@/database/utils/operationSource';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import type { HostStore } from '@/server/services/redis/agentRuntimeHost';

import type { HostOperation } from '../host/operation';
import { sha256 } from '../host/seal';
import { commandKey, directCommandId } from '../identity';

/** One request to start a turn. Repeating it must not start another. */
export interface Command {
  /** What was asked for. The same command cannot ask for something else later. */
  digest: string;
  /** What the turn remembers its cause as. Missing for a request that cannot be repeated. */
  id?: string;
  /** Ends the ID of the turn. The rest of the ID is only known once the turn is accepted. */
  key: string;
  /** The turn whose operation was written before. */
  reserved?: string;
}

const digestOf = (
  params: InternalExecAgentParams,
  agentId: string,
  operationTaskId: string | undefined,
) => {
  const { appContext, turnSource, shareGate } = params;
  const newThread = appContext?.threadId ? undefined : appContext?.newThread;
  return sha256(
    JSON.stringify([
      agentId,
      shareGate && {
        agentId: shareGate.agentId,
        shareId: shareGate.shareId,
        visitorUserId: shareGate.visitorUserId,
      },
      turnSource?.kind,
      operationTaskId,
      params.trigger,
      params.instructions,
      appContext?.topicId,
      params.prompt,
      params.model,
      params.provider,
      params.clientIds,
      params.userMessage,
      params.title,
      params.parentMessageId,
      params.fileIds,
      params.selectedToolIds,
      params.selectedSkillIds,
      params.deviceId,
      appContext?.threadId,
      newThread && {
        parent: newThread.parentThreadId,
        source: newThread.sourceMessageId,
        title: newThread.title,
        type: newThread.type,
      },
      { directory: appContext?.projectWorkingDirectoryId, project: appContext?.projectId },
      params.sourceOperationId,
      params.historyRev,
    ]),
  );
};

/**
 * Which command a request is. Requests that carry an identity always name the
 * same one. The others cannot be repeated, so each gets a turn of its own.
 */
export function commandOf(
  owner: { userId: string; workspaceId?: string },
  params: InternalExecAgentParams,
  agentId: string,
  operationTaskId?: string,
): Command {
  const { appContext, clientIds, turnSource, reservedOperationId } = params;
  const digest = digestOf(params, agentId, operationTaskId);
  if (reservedOperationId)
    return {
      digest,
      id: params.commandId ?? `reserved:${reservedOperationId}`,
      key: reservedOperationId,
      reserved: reservedOperationId,
    };
  if (turnSource?.kind === 'child')
    return { digest, id: `child:${turnSource.dispatchId}`, key: turnSource.key };

  // A queued message was accepted before. Its ID survives every delivery.
  const id =
    params.legacySteerDelivery && clientIds?.userMessageId
      ? `queued:${sha256(
          JSON.stringify([
            appContext?.topicId,
            appContext?.threadId ?? null,
            clientIds.userMessageId,
          ]),
        )}`
      : directCommandId(params, agentId, params.shareGate);
  return { digest, id, key: id ? commandKey(owner, id) : randomBytes(16).toString('hex') };
}

/**
 * The turn a command started. Its ID holds the time it was accepted, which a
 * repeated request does not know, so the turn is found by the cause it keeps.
 * The index on the metadata serves this. One cause can start several members of
 * a group, and another owner can use the same one: the key tells them apart.
 */
export async function startedTurn(
  db: LobeChatDatabase,
  { id, key, reserved }: Pick<Command, 'id' | 'key' | 'reserved'>,
  lock = false,
) {
  if (!id) return;
  const query = db
    .select()
    .from(agentOperations)
    .where(
      reserved
        ? eq(agentOperations.id, reserved)
        : and(
            sql`${agentOperations.metadata} @> ${JSON.stringify({ turn: { causeId: id } })}::jsonb`,
            endsWithGoDigest(key),
          ),
    );
  const [operation] = await (lock ? query.for('update') : query);
  return operation as HostOperation | undefined;
}

/** How long a request that died before it was stored may be repeated under its ID. */
const nameKeptMs = 5 * 60_000;
const nameKey = ({ key }: Command) => `turn:name:${key}` as const;

/**
 * The ID of the turn a command is about to start, and the topic it opens. The
 * fee and the place of a run move to the ID right before the turn is stored. A
 * process that dies in between leaves them to the repeated request, which takes
 * the same ID. That this command starts one turn does not depend on it: the
 * database decides, under a lock on the key.
 *
 * During a deployment, other servers may know only the first of the stores, or
 * only the last. What the first has goes on to the next, and the last decides,
 * so all of them find the same name.
 */
export async function nameTurn(
  stores: HostStore[],
  command: Command,
  { agentId, topicId }: { agentId: string; topicId?: string },
) {
  if (command.reserved) return { isOwn: false, topicId, turnId: command.reserved };
  let isOwn = true;
  let name = { at: Date.now(), topicId: topicId ?? idGenerator('topics') };
  for (const store of command.id ? stores : [])
    try {
      const given = JSON.stringify(name);
      const kept = (await store.setNew(nameKey(command), given, nameKeptMs))
        ? null
        : await store.get(nameKey(command));
      // Both addresses can be the same Redis, which has the name of the first then.
      if (kept && kept !== given) {
        name = { ...(JSON.parse(kept) as typeof name), ...(topicId && { topicId }) };
        isOwn = false;
      }
    } catch (error) {
      console.error('[GoAgentRuntime] The name of a turn could not be kept', error);
    }
  return {
    /** Nobody else had named it. */
    isOwn,
    topicId: name.topicId,
    turnId: goOperationId({ ...name, agentId, digest: command.key }),
  };
}

/** For a turn that is stored, which is found by its cause, or an own name that came to nothing. */
export const forgetName = async (stores: HostStore[], command: Command) => {
  if (command.id && !command.reserved)
    await Promise.all(stores.map((store) => store.delete(nameKey(command))));
};

/** Whether a command already started its turn, which only the first answer may describe. */
export const wasAccepted = async (
  { db, ...owner }: { db: LobeChatDatabase; userId: string; workspaceId?: string },
  commandId: string,
) => !!(await startedTurn(db, { id: commandId, key: commandKey(owner, commandId) }));
