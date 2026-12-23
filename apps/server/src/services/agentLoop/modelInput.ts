import { create, toBinary } from '@bufbuild/protobuf';
import type { ChatStreamPayload } from '@lobechat/model-runtime';

import type { LobeChatDatabase } from '@/database/type';
import {
  type ModelMessage,
  type StreamModelRequest,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import type { ProjectionCursor } from '@/server/modules/AgentLoop/proto/plan_pb';
import { FileService } from '@/server/services/file';

import { attachmentMaterial, readAttachments } from './attachments';
import { frozenContext } from './frozenContext';
import { carriedFields } from './historyMessages';
import { deploymentOptions } from './modelDeployment';
import { UnsupportedFeature } from './modelEvidence';
import { PrefixComparison, type PrefixSample } from './modelPrefix';
import { selectedOptions } from './modelSampling';
import type { ToolBaseline } from './modelToolChanges';
import { invalid, revoked } from './state';
import { renderToolImages } from './toolMedia';
import type { TurnStore } from './turnStore';

// Rendering and prefix comparison never read credentials or billing authority.
type Owner = Omit<
  Awaited<ReturnType<TurnStore['dispatch']>>,
  'readProviderConfig' | 'billingAgentId'
>;
type CacheEntry = {
  bytes: number;
  digest: string;
  expires: number;
  messages: ModelMessage[];
  sample?: PrefixSample;
  projection?: { projectionDigest?: string; route: string; system: string };
  size: number;
  tools?: ToolBaseline;
};
const cache = new Map<string, CacheEntry>();
// Bind a hit to the exact immutable input before any asynchronous database
// checks. A later cache eviction must not change the meaning of this request.
const expandedFrom = new WeakMap<StreamModelRequest, CacheEntry>();
const cap = 64 * 1024 * 1024;
let retained = 0;
const cacheKey = (request: Pick<StreamModelRequest, 'turnId' | 'epoch'>) =>
  [request.turnId, request.epoch].join(':');
let expiry: ReturnType<typeof setTimeout> | undefined;

function evict(key: string) {
  const item = cache.get(key);
  if (item) retained -= item.size;
  cache.delete(key);
  if (!cache.size && expiry) {
    clearTimeout(expiry);
    expiry = undefined;
  }
}

// One timer for a non-empty cache, including when the host becomes idle.
function armExpiry() {
  if (expiry) return;
  const oldest = cache.values().next().value;
  if (!oldest) return;
  expiry = setTimeout(
    () => {
      expiry = undefined;
      const now = Date.now();
      for (const [id, entry] of cache) {
        if (entry.expires > now) break;
        evict(id);
      }
      armExpiry();
    },
    Math.max(1, oldest.expires - Date.now()),
  );
  expiry.unref?.();
}

export function releasePrefix(request: Pick<StreamModelRequest, 'turnId' | 'epoch'>) {
  evict(cacheKey(request));
}

export function priorTools(request: StreamModelRequest) {
  const prior = cache.get(cacheKey(request));
  return prior?.tools && prior.expires > Date.now() ? prior : undefined;
}

export function comparePrefix(input: StreamModelRequest, owner: Owner) {
  const plan = owner.plan;
  if (plan?.tracePolicy !== 'full') return;
  const prior = cache.get(cacheKey(input));
  const baseline =
    prior?.sample && prior.expires > Date.now()
      ? { sample: prior.sample, messages: prior.messages, digest: prior.digest }
      : undefined;
  return new PrefixComparison(
    input,
    plan,
    baseline,
    input.messages.some((m) => m.parts.some(attachmentId)),
  );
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
  const expanded = {
    ...request,
    messages: [...prior.messages.slice(0, request.retainPrefix), ...request.messages],
  };
  if (request.retainPrefix === prior.messages.length) expandedFrom.set(expanded, prior);
  return expanded;
}

function renderRoute(input: StreamModelRequest, owner: Owner) {
  const route = owner.plan?.route;
  return JSON.stringify([input.model, input.provider, route?.routeRef, route?.capabilities]);
}

/** Only omit an exact prior projection. Input history and rendered messages
 * use different offsets when a system message is prepended. Authorization,
 * attachment availability and provider rendering are rechecked independently. */
export function evidencePrefix(input: StreamModelRequest, owner: Owner) {
  if (!input.acceptEvidenceDelta || owner.plan?.tracePolicy !== 'full') return;
  const hit = expandedFrom.get(input);
  if (
    !hit?.projection ||
    hit.digest !== input.baseDigest ||
    (input.evidenceBase &&
      (input.evidenceBase.requestDigest !== hit.digest ||
        input.evidenceBase.count !== input.retainPrefix + Number(!!input.systemRole) ||
        input.evidenceBase.projectionDigest !== hit.projection.projectionDigest)) ||
    hit.projection.system !== input.systemRole ||
    hit.projection.route !== renderRoute(input, owner)
  )
    return;
  return {
    digest: hit.digest,
    count: input.retainPrefix + Number(!!input.systemRole),
    projectionDigest: hit.projection.projectionDigest,
  };
}

/** The cache is an optimization only. A miss is answered before reserving a
 * billable attempt, and every hit still passes through the database fence. */
export function rememberPrefix(
  request: StreamModelRequest,
  owner?: Owner,
  cursor?: ProjectionCursor,
  sample?: PrefixSample,
  tools?: ToolBaseline,
) {
  if (!request.planDigest) return;
  const prior = expandedFrom.get(request);
  const added = prior ? request.messages.slice(request.retainPrefix) : request.messages;
  const bytes =
    (prior?.bytes ?? 0) +
    toBinary(StreamModelRequestSchema, create(StreamModelRequestSchema, { messages: added }))
      .length;
  // Referenced material may have been removed or changed independently of
  // the message list. Re-project it instead of inheriting stale evidence.
  const projection =
    owner?.plan?.tracePolicy === 'full' &&
    (!prior || prior.projection) &&
    !added.some((item) => item.parts.some(attachmentId))
      ? {
          route: renderRoute(request, owner),
          system: request.systemRole,
          projectionDigest:
            cursor?.requestDigest === request.planDigest &&
            cursor.count === request.messages.length + Number(!!request.systemRole)
              ? cursor.projectionDigest
              : undefined,
        }
      : undefined;
  if (!request.messages.length) return;
  let size =
    256 +
    bytes +
    (projection ? Buffer.byteLength(projection.system) + Buffer.byteLength(projection.route) : 0);
  const key = cacheKey(request);
  evict(key);
  if (size > cap) return;
  if (tools) {
    const placementBytes = Buffer.byteLength(JSON.stringify(tools));
    if (size + placementBytes <= cap) size += placementBytes;
    else tools = undefined;
  }
  if (sample && size + sample.bytes + 512 <= cap) size += sample.bytes + 512;
  else sample = undefined;
  const now = Date.now();
  for (const [id, item] of cache) {
    if (retained + size <= cap && cache.size < 4096 && item.expires > now) break;
    evict(id);
  }
  cache.set(key, {
    bytes,
    digest: request.planDigest,
    expires: now + 120000,
    messages: request.messages,
    sample,
    tools,
    projection,
    size,
  });
  retained += size;
  armExpiry();
}

function attachmentId(part: ModelMessage['parts'][number]) {
  return (
    part.attachmentRef ||
    (part.origin.startsWith('attachment:') && part.kind === 'text' ? part.id : '')
  );
}

function visiblePart(owner: Owner, input: StreamModelRequest, part: ModelMessage['parts'][number]) {
  if (!part.routeRef && !part.provider) return true;
  const route = owner.plan?.route;
  if (
    route?.routeRef &&
    part.routeRef === route.routeRef &&
    part.provider &&
    part.provider === route.provider &&
    part.provider === input.provider
  )
    return true;
  if (part.required) revoked();
  return false;
}

async function attachments(db: LobeChatDatabase, owner: Owner, input: StreamModelRequest) {
  const ids = input.messages.flatMap((item) =>
    item.parts
      .filter((part) => visiblePart(owner, input, part))
      .map(attachmentId)
      .filter(Boolean),
  );
  const attached = new Map<string, { mime: string; url: string; text?: string; version: bigint }>();
  if (!ids.length) return attached;
  const rows = await readAttachments(
    db,
    owner,
    input.messages.map(({ id }) => id),
    ids,
  );
  for (const row of rows) {
    const material = attachmentMaterial(row, false);
    if (material && row.url && row.mime)
      attached.set(row.messageId + ':' + material.id, {
        mime: row.mime,
        url: row.url,
        text: material.kind === 'excerpt' ? material.text : undefined,
        version: material.version,
      });
  }
  return attached;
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
  const options = selectedOptions(plan?.route?.optionsJson, input.plan?.route?.optionsJson);
  // Apply the host's output budget after sampler negotiation, including
  // on retries. Keep an implicit default out of the options inherited by
  // switchRoute so the next model can choose its own reservation.
  const reserved = Number(plan?.route?.reservedOutput ?? 0n);
  const frozen = frozenContext(plan);
  if (reserved > 0 && (!frozen || typeof options.max_tokens === 'number')) {
    if (!Number.isSafeInteger(reserved)) invalid();
    options.max_tokens =
      typeof options.max_tokens === 'number' ? Math.min(options.max_tokens, reserved) : reserved;
  }
  const payload: ChatStreamPayload = {
    ...frozen?.modelParameters,
    ...options,
    ...deploymentOptions(input.provider, owner.modelDeployment),
    messages: [],
    model,
    stream: frozen?.modelParameters.stream ?? true,
  };
  if (systemRole) payload.messages.push({ content: systemRole, role: 'system' });
  const attached = await attachments(db, owner, input);
  for (const item of input.messages) {
    const { role, content, toolCalls, toolCallId, reasoning, signature } = item;
    if (role !== 'user' && role !== 'assistant' && role !== 'system' && role !== 'tool') invalid();
    const sameChannel =
      role === 'assistant' &&
      !!plan?.route?.routeRef &&
      input.provider === plan.route.provider &&
      item.provider === input.provider &&
      item.routeRef === plan.route.routeRef;
    const scoped = sameChannel && supports('signatures');
    const message: ChatStreamPayload['messages'][number] = { role, content };
    if ((toolCallId || toolCalls.length || role === 'tool') && !supports('tools'))
      throw new UnsupportedFeature();
    if (toolCallId) message.tool_call_id = toolCallId;
    if (role === 'tool' && item.name) message.name = item.name;
    if (toolCalls.length)
      message.tool_calls = toolCalls.map((call) => ({
        function: { name: call.name, arguments: call.argumentsJson },
        id: call.id,
        type: 'function',
        thoughtSignature: !frozen && scoped && call.signature ? call.signature : undefined,
      }));
    if (frozen) {
      // A step of this turn is repeated the way the messages engine repeats a
      // stored one, so it reads the same when the next turn loads it. That
      // leaves out the signature of a call.
      if (sameChannel && frozen.replayReasoning && (reasoning || signature)) {
        message.reasoning = { content: reasoning, ...(signature && { signature }) };
        if (signature)
          message.content = [
            { signature, thinking: reasoning, type: 'thinking' },
            { text: content, type: 'text' },
          ];
      }
    } else if ((reasoning && sameChannel && supports('reasoning')) || (signature && scoped))
      message.reasoning = {
        content: supports('reasoning') ? reasoning : '',
        signature: scoped && signature ? signature : undefined,
      };
    const carried = carriedFields(item);
    if (carried) {
      payload.messages.push({ ...message, ...carried });
      continue;
    }
    if (item.parts.length) {
      const visibleImages = item.parts.filter(
        (part) => part.kind === 'tool-image' && visiblePart(owner, input, part),
      );
      const parts = item.parts.filter((part) => part.kind !== 'tool-image');
      if (visibleImages.length) {
        message.content = await renderToolImages(
          { ...item, parts: visibleImages },
          model,
          input.provider,
          !!supports('image'),
        );
      }
      if (parts.length && typeof message.content === 'string')
        message.content = message.content ? [{ type: 'text', text: message.content }] : [];
      for (const part of parts) {
        if (!Array.isArray(message.content)) invalid();
        if (!visiblePart(owner, input, part)) {
          // Match the worker's portable projection, including attachment-only turns.
          message.content.push({
            type: 'text',
            text: '[Historical attachment unavailable on this route]',
          });
          continue;
        }
        const reference = attachmentId(part);
        if (!reference) {
          if (part.text) message.content.push({ type: 'text', text: part.text });
          continue;
        }
        const file = attached.get(item.id + ':' + reference);
        if (!file || (part.version && part.version !== file.version)) {
          if (part.required) revoked();
          continue;
        }
        const media = file.mime.split('/')[0];
        if (!['image', 'video', 'audio'].includes(media) || !supports(media)) {
          if (file.text !== undefined && (part.kind === 'excerpt' || part.kind === 'text')) {
            message.content.push({ type: 'text', text: file.text });
          } else if (part.required) throw new UnsupportedFeature();
          continue;
        }
        // Only sign a scoped binary after checking the active route's abilities.
        const url = await new FileService(db, owner.userId, owner.workspaceId).getFullFileUrl(
          file.url,
        );
        if (media === 'image') message.content.push({ type: 'image_url', image_url: { url } });
        else if (media === 'video') message.content.push({ type: 'video_url', video_url: { url } });
        else message.content.push({ type: 'audio_url', audio_url: { url, mimeType: file.mime } });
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
