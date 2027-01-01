import { Code, ConnectError } from '@connectrpc/connect';
import { AgentDocumentsIdentifier } from '@lobechat/builtin-tool-agent-documents';
import { nanoid } from '@lobechat/utils';
import { decodeJwt } from 'jose';
import { z } from 'zod';

import { AgentModel } from '@/database/models/agent';
import { MessageModel } from '@/database/models/message';
import type { LobeChatDatabase } from '@/database/type';
import { fileEnv } from '@/envs/file';
import { ServerBlobStore } from '@/server/modules/AgentRuntime/adapters/ServerBlobStore';
import type { GoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { createUserTurnAnchor } from '@/server/services/aiAgent/pipeline/resolveUserMessageParentId';
import {
  deletedContextSources,
  heldAgentDocuments,
  revokedContextSources,
} from '@/server/services/contextReplay';
import { narrowLegacyDocumentSources } from '@/server/services/contextReplay/legacySources';
import { archiveToolResultIfNeeded } from '@/server/services/toolExecution/archiveToolResult';
import { mayPostToChannels } from '@/server/services/toolExecution/channelPostAccess';
import {
  resolveLhServerUrl,
  signDeviceRunToken,
} from '@/server/services/toolExecution/preprocessLhCommand';
import { uploadDeviceImageRead } from '@/server/services/toolExecution/serverRuntimes/deviceImageRead';
import { resolveContentWorkspaceId } from '@/server/services/toolExecution/serverRuntimes/resolveWorkspaceScope';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import { snapshotStore } from '../start/snapshots';
import { turnClient } from '../turn/client';
import type { HostOperation } from './operation';
import type { ContextLook, LookAgain, MergeMaterials } from './refresh';
import type { ToolRunFacts, ToolStepFacts } from './runtime';
import { SealError } from './seal';

const ANCHOR_USER_MESSAGE = 'anchor_user_message';
const CHECK_SOURCES = 'check_context_sources';
const FIND_DELETED_SOURCES = 'find_deleted_sources';
const FIND_HELD_DOCUMENTS = 'find_held_documents';
const FIND_UNUSED_SOURCES = 'find_unused_document_sources';
const LOOK_AGAIN = 'look_again';
const REFRESH_MATERIALS = 'refresh_materials';
const SIGN_DEVICE_RUN = 'sign_device_run';

/**
 * Answered anew each time, and never kept: one answer is a secret, and the others
 * are about the state of this very moment.
 */
export const isUnkept = ({ apiName, internal }: { apiName: string; internal: boolean }) =>
  internal &&
  [
    ANCHOR_USER_MESSAGE,
    CHECK_SOURCES,
    FIND_DELETED_SOURCES,
    FIND_HELD_DOCUMENTS,
    FIND_UNUSED_SOURCES,
    LOOK_AGAIN,
    REFRESH_MATERIALS,
    SIGN_DEVICE_RUN,
  ].includes(apiName);

const lookArguments = z.object({
  documentReads: z
    .array(z.object({ agentId: z.string().optional(), documentId: z.string() }))
    .optional(),
  enabledToolIds: z.array(z.string()),
  facts: z.array(z.string()).optional(),
  messages: z.array(
    z.object({
      createdAt: z.union([z.number(), z.string()]).optional(),
      id: z.string().optional(),
      role: z.string(),
    }),
  ),
  referring: z.array(z.object({ content: z.string(), role: z.string() })).optional(),
  relist: z
    .object({
      activatedSkills: z.array(z.looseObject({ identifier: z.string() })),
      agentMode: z.boolean(),
    })
    .optional(),
  sandbox: z.looseObject({}).optional(),
  visibleMessageIds: z.array(z.string()),
});
const patchArguments = z.object({ patches: z.array(z.record(z.string(), z.unknown())) });
const idArguments = z.object({ ids: z.array(z.string()) });
const archiveArguments = z.object({
  /** The device tool whose result is too long. */
  apiName: z.string(),
  content: z.string(),
  identifier: z.string(),
});
const imageArguments = z.object({ data: z.string().min(1), mimeType: z.string().optional() });
const signArguments = z.object({ deviceId: z.string().min(1) });
const deviceImageArguments = z.object({
  cwd: z.string().optional(),
  deviceId: z.string().min(1),
  deviceWorkspaceId: z.string().optional(),
  path: z.string(),
  /** What the device answered, which names the image without showing it. */
  result: z.object({
    content: z.string().optional(),
    state: z.record(z.string(), z.unknown()).optional(),
    success: z.boolean().optional(),
  }),
});

export interface InternalCall {
  db: LobeChatDatabase;
  operation: HostOperation;
  request: { apiName: string; argumentsJson: string; toolCallId: string };
  run: ToolRunFacts;
  step: ToolStepFacts;
}

/** Whose data the turn works on, which need not be where its device is. */
const contentWorkspace = (db: LobeChatDatabase, { agentId, workspaceId }: HostOperation) =>
  resolveContentWorkspaceId({
    agentId: agentId ?? undefined,
    serverDB: db,
    workspaceId: workspaceId ?? undefined,
  });

/**
 * Whether a private agent answers a colleague as its owner, as `ServerToolTransport` finds it out for
 * the tools that run here. It also goes on as for the owner when this cannot be read.
 */
async function answersSomeoneElse({ db, operation }: UnkeptCall) {
  const { agentId, topicId, userId, workspaceId } = operation;
  if (!agentId) return false;
  try {
    const model = new AgentModel(db, userId, workspaceId ?? undefined);
    return (await model.getRunAgentAccess(agentId, topicId)).answersSomeoneElse;
  } catch (error) {
    turnLog.warn('could not read whom the agent answers', { error, operationId: operation.id });
    return false;
  }
}

/**
 * What `lh` signs in with in a command on the device. There is no token for a visitor, nor when a
 * private agent answers a colleague as its owner.
 */
async function signDeviceRun(call: UnkeptCall) {
  const { db, operation, request, run } = call;
  const { deviceId } = signArguments.parse(JSON.parse(request.argumentsJson));
  const token = await signDeviceRunToken({
    channelPost: mayPostToChannels(run.principal?.actor?.bot),
    deviceId,
    operationId: operation.id,
    shareVisitor: !!run.principal?.actor?.shareVisitor || (await answersSomeoneElse(call)),
    userId: operation.userId,
    workspaceId: await contentWorkspace(db, operation),
  });
  const expiresAtMs = token && decodeJwt(token).exp! * 1000;
  return {
    content: JSON.stringify({ expiresAtMs, server: resolveLhServerUrl(), token }),
    success: true,
  };
}

type UnkeptCall = Omit<InternalCall, 'step'>;

export interface UnkeptServices {
  db: LobeChatDatabase;
  deployment: GoAgentRuntimeDeployment;
  lookAgain?: LookAgain;
  mergeMaterials?: MergeMaterials;
}

// The engine asks again for as long as the answer is only delayed.
const refusal = (reason: unknown) =>
  new ConnectError(`Cannot change the materials: ${reason}`, Code.InvalidArgument);

/** Asking again would not make them readable. */
const readable = <T>(schema: z.ZodType<T>, { argumentsJson }: InternalCall['request']): T => {
  try {
    return schema.parse(JSON.parse(argumentsJson));
  } catch (error) {
    throw refusal(error);
  }
};

/** What changed since the last request without a call of the turn. */
async function lookAround(
  { deployment, lookAgain }: UnkeptServices,
  { operation, request, run, step }: InternalCall,
) {
  if (!lookAgain) throw refusal('nobody does it');
  const look = readable(lookArguments, request) as ContextLook;
  const materialsPatch = await lookAgain({ look, operation, run, step }, deployment);
  return { content: '', state: { materialsPatch }, success: true };
}

/** The changes that calls of one batch made to the materials, as one. */
async function refreshMaterials(
  { deployment, mergeMaterials }: UnkeptServices,
  { operation, request, run, step }: InternalCall,
) {
  if (!mergeMaterials) throw refusal('nobody does it');
  const { patches } = readable(patchArguments, request);
  try {
    const materialsPatch = await mergeMaterials({ operation, patches, run, step }, deployment);
    return { content: '', state: { materialsPatch }, success: true };
  } catch (error) {
    throw error instanceof SealError ? refusal(error) : error;
  }
}

/**
 * Where a message of the user that joins the turn now is stored: at the end of
 * the branch the user looks at, as `injectQueuedFollowUp` does it.
 */
async function anchorUserMessage({ db, operation }: UnkeptCall) {
  const { appContext, threadId, topicId, userId, workspaceId } = operation;
  if (!topicId) return { content: '', state: {}, success: true };
  const parentId = await createUserTurnAnchor(
    new MessageModel(db, userId, workspaceId ?? undefined),
    {
      allowShareVisitor: false,
      groupId: appContext?.groupId ?? undefined,
      threadId: threadId ?? null,
      topicId,
    },
  ).resolveParentId();
  return { content: '', state: { parentId }, success: true };
}

export function answerUnkept(services: UnkeptServices, unkept: Omit<InternalCall, 'db'>) {
  const call = { ...unkept, db: services.db };
  switch (call.request.apiName) {
    case ANCHOR_USER_MESSAGE: {
      return anchorUserMessage(call);
    }
    case FIND_DELETED_SOURCES: {
      return findDeletedSources(call);
    }
    case FIND_HELD_DOCUMENTS: {
      return findHeldDocuments(call);
    }
    case FIND_UNUSED_SOURCES: {
      return findUnusedSources(services, call);
    }
    case LOOK_AGAIN: {
      return lookAround(services, call);
    }
    case REFRESH_MATERIALS: {
      return refreshMaterials(services, call);
    }
    case SIGN_DEVICE_RUN: {
      return signDeviceRun(call);
    }
    default: {
      return checkContextSources(call);
    }
  }
}

const documentAccess = ({ db, operation, run }: UnkeptCall) => ({
  agentId: operation.appContext?.editingAgentId ?? operation.agentId ?? undefined,
  db,
  shareVisitor: run.principal?.actor?.shareVisitor,
  topicId: operation.topicId ?? undefined,
  userId: operation.userId,
  workspaceId: operation.workspaceId ?? undefined,
});

/** The sources of the context that the turn may no longer read. */
async function checkContextSources(call: UnkeptCall) {
  const { ids } = idArguments.parse(JSON.parse(call.request.argumentsJson));
  const revoked = await revokedContextSources(documentAccess(call), ids);
  return { content: '', state: { revoked }, success: true };
}

/** Which of the sources that the turn may no longer read nobody can read any more. */
async function findDeletedSources({ db, request }: UnkeptCall) {
  const { ids } = idArguments.parse(JSON.parse(request.argumentsJson));
  return {
    content: '',
    state: { deleted: await deletedContextSources({ db }, ids) },
    success: true,
  };
}

/** Which ids that tools named are documents of the agent, with the ids of their bindings. */
async function findHeldDocuments(call: UnkeptCall) {
  const { ids } = idArguments.parse(JSON.parse(call.request.argumentsJson));
  const held = await heldAgentDocuments(documentAccess(call), ids);
  return { content: '', state: { held }, success: true };
}

/**
 * Which documents the snapshots of these messages name as sources although no request can have shown
 * them. The engine takes them out of the ones it stores, see `narrowLegacyDocumentSources`. Without
 * `unused` that cannot be told, and the lists stay as they are.
 */
async function findUnusedSources({ deployment }: UnkeptServices, call: UnkeptCall) {
  const { ids } = idArguments.parse(JSON.parse(call.request.argumentsJson));
  const { store } = snapshotStore(turnClient(deployment));
  const { snapshots, storeFailed } = await store.getMany(call.operation.userId, ids);
  const narrowed = await narrowLegacyDocumentSources(documentAccess(call), snapshots, {
    replace: storeFailed ? undefined : store.replace,
  });
  const unused = new Set<string>();
  for (const [id, { sourceIds }] of Object.entries(snapshots)) {
    const kept = new Set(narrowed[id].sourceIds);
    for (const source of sourceIds) if (!kept.has(source)) unused.add(source);
  }
  return {
    content: '',
    state: narrowed === snapshots ? {} : { unused: [...unused] },
    success: true,
  };
}

export async function runInternalCall({ db, operation, request, run, step }: InternalCall) {
  const { agentId, topicId, userId } = operation;
  const workspaceId = operation.workspaceId ?? undefined;
  switch (request.apiName) {
    case 'archive_tool_result': {
      const { apiName, content, identifier } = archiveArguments.parse(
        JSON.parse(request.argumentsJson),
      );
      const archived = await archiveToolResultIfNeeded({
        agentId,
        apiName,
        canReadArchive: [...run.tools.enabledIds, ...(step.activatedToolIds ?? [])].includes(
          AgentDocumentsIdentifier,
        ),
        content,
        identifier,
        limit: run.agent?.chatConfig?.toolResultMaxLength,
        serverDB: db,
        toolCallId: request.toolCallId,
        topicId,
        userId,
        workspaceId,
      });
      return { content: archived.content, success: true };
    }
    case 'save_generated_image': {
      const { data, mimeType } = imageArguments.parse(JSON.parse(request.argumentsJson));
      const extension = mimeType?.split('/')[1] || 'png';
      const day = new Date().toISOString().split('T')[0];
      const { fileId, url } = await new ServerBlobStore(db, userId, workspaceId).persistBase64(
        data,
        `${fileEnv.NEXT_PUBLIC_S3_FILE_PATH}/generations/${day}/${nanoid()}.${extension}`,
      );
      return { content: '', state: { fileId, url }, success: true };
    }
    case 'upload_device_image': {
      const { cwd, deviceId, deviceWorkspaceId, path, result } = deviceImageArguments.parse(
        JSON.parse(request.argumentsJson),
      );
      const { content, state } = await uploadDeviceImageRead(result, {
        args: { path },
        cwd,
        deviceId,
        deviceWorkspaceId,
        getContentWorkspaceId: () => contentWorkspace(db, operation),
        serverDB: db,
        userId,
        visitor: run.principal?.actor?.shareVisitor,
      });
      return { content: content ?? '', state, success: true };
    }
    default: {
      throw new Error(`Unknown internal call ${request.apiName}`);
    }
  }
}
