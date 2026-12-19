import { toBinary } from '@bufbuild/protobuf';
import type { ChatStreamPayload } from '@lobechat/model-runtime';
import { agentShareFileAccessScope, ordinaryFileAccessScope } from '@lobechat/types';
import { and, eq, inArray, isNull } from 'drizzle-orm';

import { files, messages, messagesFiles } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { fileMatchesAccessScope } from '@/database/utils/fileVisibility';
import { notTrashed } from '@/database/utils/softDelete';
import {
  type ModelMessage,
  type StreamModelRequest,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { FileService } from '@/server/services/file';

import { UnsupportedFeature } from './modelEvidence';
import { invalid } from './state';
import type { TurnStore } from './turnStore';

type Owner = Awaited<ReturnType<TurnStore['dispatch']>>;
type CacheEntry = { bytes: number; digest: string; expires: number; messages: ModelMessage[] };
const cache = new Map<string, CacheEntry>();
const cap = 64 * 1024 * 1024;
let retained = 0;
const cacheKey = (request: StreamModelRequest) => [request.turnId, request.epoch].join(':');

function evict(key: string) {
  const item = cache.get(key);
  if (item) retained -= item.bytes;
  cache.delete(key);
}

export function expandPrefix(request: StreamModelRequest) {
  if (!request.baseDigest && !request.retainPrefix) return request;
  const key = cacheKey(request);
  const prior = cache.get(key);
  if (
    !prior ||
    prior.digest !== request.baseDigest ||
    prior.expires <= Date.now() ||
    request.retainPrefix > prior.messages.length
  ) {
    if (prior && prior.expires <= Date.now()) evict(key);
    return;
  }
  return {
    ...request,
    messages: [...prior.messages.slice(0, request.retainPrefix), ...request.messages],
  };
}

/** The cache is an optimization only. A miss is answered before reserving a
 * billable attempt, and every hit still passes through the database fence. */
export function rememberPrefix(request: StreamModelRequest) {
  if (!request.planDigest) return;
  const bytes = toBinary(StreamModelRequestSchema, request).length;
  const key = cacheKey(request);
  evict(key);
  if (bytes > cap) return;
  const now = Date.now();
  for (const [id, item] of cache) {
    if (retained + bytes <= cap && item.expires > now) break;
    evict(id);
  }
  cache.set(key, {
    bytes,
    digest: request.planDigest,
    expires: now + 120000,
    messages: request.messages,
  });
  retained += bytes;
}

async function attachments(db: LobeChatDatabase, owner: Owner, input: StreamModelRequest) {
  const ids = input.messages.flatMap((item) =>
    item.parts.map((part) => part.attachmentRef).filter(Boolean),
  );
  if (!ids.length) return new Map<string, { url: string; mime: string; name: string }>();
  const rows = await db
    .select({ id: files.id, mime: files.fileType, url: files.url, name: files.name })
    .from(files)
    .innerJoin(messagesFiles, eq(files.id, messagesFiles.fileId))
    .innerJoin(messages, eq(messages.id, messagesFiles.messageId))
    .where(
      and(
        eq(messages.topicId, owner.topicId),
        inArray(files.id, ids),
        notTrashed(messages.isDeleted),
        notTrashed(files.isDeleted),
        fileMatchesAccessScope(
          files.metadata,
          owner.agentShare ? agentShareFileAccessScope(owner.agentShare) : ordinaryFileAccessScope,
        ),
        owner.workspaceId
          ? and(
              eq(files.workspaceId, owner.workspaceId),
              eq(messages.workspaceId, owner.workspaceId),
            )
          : and(
              eq(files.userId, owner.userId),
              isNull(files.workspaceId),
              eq(messages.userId, owner.userId),
              isNull(messages.workspaceId),
            ),
      ),
    );
  const service = new FileService(db, owner.userId, owner.workspaceId);
  return new Map(
    await Promise.all(
      rows.map(
        async (item) =>
          [item.id, { ...item, url: await service.getFullFileUrl(item.url) }] as const,
      ),
    ),
  );
}

export async function payloadFor(
  db: LobeChatDatabase,
  owner: Owner,
  input: StreamModelRequest,
): Promise<ChatStreamPayload> {
  const { plan } = owner;
  const { model, systemRole } = input;
  // Requested names and versions select a subset. The model only sees the
  // trusted definitions from the stored plan, never worker-supplied schemas.
  const requested = input.plan?.tools ?? [];
  const available = new Map(plan?.tools.map((tool) => [tool.name, tool]));
  const selected = requested.map((item) => {
    const tool = available.get(item.name);
    if (!tool || tool.version !== item.version) invalid();
    available.delete(item.name);
    return tool;
  });
  const supports = (feature: string) => !plan || plan.route?.capabilities.includes(feature);
  if (selected.length && !supports('tools')) throw new UnsupportedFeature();
  const payload: ChatStreamPayload = {
    ...JSON.parse(plan?.route?.optionsJson || '{}'),
    messages: [],
    model,
    stream: true,
  };
  if (systemRole) payload.messages.push({ content: systemRole, role: 'system' });
  const attached = await attachments(db, owner, input);
  for (const item of input.messages) {
    const { role, content, toolCalls, toolCallId, reasoning, signature } = item;
    if (role !== 'user' && role !== 'assistant' && role !== 'system' && role !== 'tool') invalid();
    const scoped =
      supports('signatures') &&
      plan?.route &&
      item.provider === input.provider &&
      item.routeRef === plan.route.routeRef;
    const message: ChatStreamPayload['messages'][number] = { role, content };
    if ((toolCallId || toolCalls.length || role === 'tool') && !supports('tools'))
      throw new UnsupportedFeature();
    if (toolCallId) message.tool_call_id = toolCallId;
    if (toolCalls.length)
      message.tool_calls = toolCalls.map((call) => ({
        function: { name: call.name, arguments: call.argumentsJson },
        id: call.id,
        type: 'function',
        thoughtSignature: scoped && call.signature ? call.signature : undefined,
      }));
    if ((reasoning && supports('reasoning')) || (signature && scoped))
      message.reasoning = {
        content: reasoning,
        signature: scoped && signature ? signature : undefined,
      };
    if (item.parts.length) {
      message.content = content ? [{ type: 'text', text: content }] : [];
      for (const part of item.parts) {
        if (!part.attachmentRef) {
          if (part.text) message.content.push({ type: 'text', text: part.text });
          continue;
        }
        const file = attached.get(part.attachmentRef);
        if (!file) {
          if (part.required) invalid();
          continue;
        }
        const media = file.mime.split('/')[0];
        if (['image', 'video', 'audio'].includes(media) && !supports(media)) {
          if (part.required) throw new UnsupportedFeature();
          message.content.push({
            type: 'text',
            text: '[Attached ' + media + ': ' + file.name + ']',
          });
          continue;
        }
        if (file.mime.startsWith('image/'))
          message.content.push({ type: 'image_url', image_url: { url: file.url } });
        else if (file.mime.startsWith('video/'))
          message.content.push({ type: 'video_url', video_url: { url: file.url } });
        else if (file.mime.startsWith('audio/'))
          message.content.push({
            type: 'audio_url',
            audio_url: { url: file.url, mimeType: file.mime },
          });
        else
          message.content.push({
            type: 'text',
            text:
              '[Attached file ' +
              file.name +
              ' (' +
              file.mime +
              '), ID ' +
              part.attachmentRef +
              ']',
          });
      }
    }
    payload.messages.push(message);
  }
  if (selected.length)
    payload.tools = selected.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: JSON.parse(tool.schemaJson),
      },
    }));
  return payload;
}
