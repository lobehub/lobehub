import { BRANDING_PROVIDER } from '@lobechat/business-const';
import { isRecord } from '@lobechat/utils/object';
import { and, eq, sql } from 'drizzle-orm';
import { type ModelAbilities, ModelProvider } from 'model-bank';
import { z } from 'zod';

import { loadModels } from '@/business/client/model-bank/loadModels';
import { aiModels, aiProviders } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { buildWorkspaceWhere } from '@/database/utils/workspace';
import { getServerFeatureFlagsStateFromRuntimeConfig } from '@/server/featureFlags';
import {
  findEnabledServerChatModel,
  inspectModelChannel,
  type ProviderConfigReader,
  resolveProviderResponseApiMode,
} from '@/server/modules/ModelRuntime';

import { ClientRelayUnavailable } from './admissionError';
import { deploymentAlias, deploymentOptions } from './modelDeployment';
import type { Scope } from './state';

export type RouteScope = Scope & { shareVisitor?: boolean };

const parameters = z
  .object({
    deploymentName: z.string().optional(),
    frequency_penalty: z.number().finite().min(-2).max(2).nullish(),
    max_tokens: z.number().int().positive().nullish(),
    presence_penalty: z.number().finite().min(-2).max(2).nullish(),
    temperature: z.number().finite().min(0).max(2).nullish(),
    top_p: z.number().finite().min(0).max(1).nullish(),
  })
  .strict();

const limits = (n?: number | null) =>
  n != null && Number.isSafeInteger(n) && n > 0 ? n : undefined;

/** The model picker treats a non-empty abilities row as a full override.
 * An id on another provider never grants capabilities to an unknown route. */
export function capabilitiesFor(
  provider: string,
  model: string,
  userAbilities: unknown,
  card?: ModelAbilities | null,
  apiMode?: string,
) {
  const abilities =
    isRecord(userAbilities) && Object.keys(userAbilities).length > 0 ? userAbilities : card;
  const capabilities = ['text'];
  if (abilities?.functionCall === true) capabilities.push('tools');
  if (abilities?.reasoning === true) capabilities.push('reasoning');
  if (abilities?.vision === true) capabilities.push('image');
  if (abilities?.audio === true) capabilities.push('audio');
  if (abilities?.video === true) capabilities.push('video');
  if (abilities?.files === true) capabilities.push('files');
  // Only transports with scoped signature replay may receive opaque state.
  // A provider switch still invalidates it through routeRef.
  if (
    abilities?.reasoning === true &&
    (['google', 'googleVertexAI', 'anthropic', 'bedrock'].includes(provider) ||
      apiMode === 'responses' ||
      (['openai', 'azure', 'lobehub', 'githubcopilot'].includes(provider) &&
        /(?:^|\/)(?:claude-|gemini-|gpt-5|o[1-9])/i.test(model)))
  )
    capabilities.push('signatures');
  return capabilities;
}

// Admission compares only revisions under its commit lock. Keep the
// predicates shared with readModelChannel so secrets and SDK discovery
// are never needed a second time to validate the prepared route.
function channelFilters(owner: RouteScope, provider: string, model: string) {
  const scope = { userId: owner.userId, workspaceId: owner.workspaceId ?? undefined };
  return {
    provider: and(eq(aiProviders.id, provider), buildWorkspaceWhere(scope, aiProviders)),
    model: and(
      eq(aiModels.id, model),
      eq(aiModels.providerId, provider),
      buildWorkspaceWhere(scope, aiModels),
    ),
  };
}

export function channelStamp(owner: RouteScope, provider: string, model: string) {
  const where = channelFilters(owner, provider, model);
  return sql<string>`jsonb_build_array(
    (select jsonb_build_array(${aiProviders._id}, xmin::text, ctid::text) from ${aiProviders}
      where ${where.provider} order by ${aiProviders._id} limit 1),
    (select jsonb_build_array(${aiModels._id}, xmin::text, ctid::text) from ${aiModels}
      where ${where.model} order by ${aiModels._id} limit 1)
  )::text`;
}

/** Select the model and encrypted provider row in one statement. A route can
 * legitimately have only a server model, so retain the empty side of each join.
 * xmin distinguishes replacing a credential then restoring the original bytes.
 * Keep the reader local to this dispatch, never inside a Plan or evidence. */
export async function readModelChannel(
  db: LobeChatDatabase,
  owner: RouteScope,
  provider: string,
  model: string,
) {
  const scope = { userId: owner.userId, workspaceId: owner.workspaceId ?? undefined };
  const where = channelFilters(owner, provider, model);
  const [row] = await db
    .select({
      provider: {
        id: aiProviders._id,
        config: aiProviders.config,
        fetchOnClient: aiProviders.fetchOnClient,
        keyVaults: aiProviders.keyVaults,
        settings: aiProviders.settings,
      },
      providerRevision: sql<string | null>`${aiProviders}.xmin::text`,
      model: {
        id: aiModels._id,
        config: aiModels.config,
        contextWindowTokens: aiModels.contextWindowTokens,
        abilities: aiModels.abilities,
      },
      modelRevision: sql<string | null>`${aiModels}.xmin::text`,
    })
    .from(sql`(values (1)) as channel(origin)`)
    .leftJoin(aiProviders, where.provider)
    .leftJoin(aiModels, where.model)
    .orderBy(aiProviders._id, aiModels._id)
    .limit(1);
  const snapshot = row.provider ?? undefined;
  const read: ProviderConfigReader = async () => snapshot;
  const revision = JSON.stringify([
    scope.workspaceId,
    model,
    snapshot?.id,
    row.providerRevision,
    row.model?.id,
    row.modelRevision,
  ]);
  const channel = await inspectModelChannel(provider, scope.userId, snapshot, revision);
  // Shared visitors and platform providers always run server-side. On a
  // client-only route, a browser tool claim cannot authorize an LLM relay.
  // Check at admission and again immediately before reserving an attempt.
  if (
    channel.clientRequested &&
    !owner.shareVisitor &&
    provider !== BRANDING_PROVIDER &&
    provider !== ModelProvider.LobeHub &&
    (await getServerFeatureFlagsStateFromRuntimeConfig(scope.userId)).enableLlmRelay
  )
    throw new ClientRelayUnavailable();
  return { ...channel, read, row: row.model };
}

export async function routeFacts(
  db: LobeChatDatabase,
  owner: RouteScope,
  provider: string,
  model: string,
  optionsJson: string,
) {
  const workspace = owner.workspaceId ?? undefined;
  const [channel, server, bank] = await Promise.all([
    readModelChannel(db, owner, provider, model),
    findEnabledServerChatModel(provider, model).catch(() => undefined),
    loadModels(),
  ]);
  const mode = await resolveProviderResponseApiMode(
    db,
    owner.userId,
    provider,
    workspace,
    channel.read,
  );
  const { row } = channel;
  const card = server ?? bank.find((item) => item.id === model && item.providerId === provider);
  const capabilities = capabilitiesFor(
    provider,
    model,
    row?.abilities,
    card?.abilities,
    mode,
  ).filter((ability) => channel.replay || (ability !== 'signatures' && ability !== 'reasoning'));
  const declaredWindow = limits(row?.contextWindowTokens) ?? limits(card?.contextWindowTokens);
  const window = declaredWindow ?? 32768;
  const raw = parameters.parse(JSON.parse(optionsJson));
  // A switch can carry across sampling parameters, never the previous
  // endpoint. Freeze this route's alias from its own scoped model row.
  delete raw.deploymentName;
  const alias = deploymentAlias(row?.config) ?? deploymentAlias(card?.config);
  const cap = Math.min(limits(card?.maxOutput) ?? window - 1, window - 1);
  const reserved = Math.max(
    1,
    Math.min(cap, raw.max_tokens ?? Math.min(4096, Math.floor(window / 2))),
  );
  const options = Object.fromEntries(Object.entries(raw).filter(([, value]) => value != null));
  if (raw.max_tokens) options.max_tokens = reserved;
  return {
    authorizationRef: channel.binding,
    capabilities,
    windowEstimated: declaredWindow === undefined,
    window,
    reserved,
    options: JSON.stringify({ ...options, ...deploymentOptions(provider, alias) }),
    protocol: mode ?? 'model-runtime',
  };
}
