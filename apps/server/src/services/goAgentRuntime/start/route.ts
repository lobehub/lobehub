import { createHash } from 'node:crypto';

import { create } from '@bufbuild/protobuf';
import { BRANDING_PROVIDER } from '@lobechat/business-const';
import type { FrozenModelFacts } from '@lobechat/mecha';
import { getModelPricing, getModelPropertyWithFallback } from '@lobechat/model-runtime';
import { providerRuntimeMap } from '@lobechat/model-runtime/runtimeMap';
import { type ModelRoute, ModelRouteSchema } from '@lobechat/proto/agent-runtime/input';
import { and, eq } from 'drizzle-orm';
import { ModelProvider, type Pricing } from 'model-bank';

import {
  type BilledRouteInput,
  resolveBilledRoute,
} from '@/business/server/agent-run/agentRuntimeModelRoute';
import { resolveExecutionModelId } from '@/business/server/resolveExecutionModel';
import { aiProviders } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { buildWorkspaceWhere } from '@/database/utils/workspace';
import { resolveProviderRelay } from '@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import {
  buildPayloadFromKeyVaults,
  describeProviderConnection,
  resolveRuntimeProvider,
} from '@/server/modules/ModelRuntime';
import { resolveContextWindowTokens } from '@/server/services/agentRuntime/AgentRuntimeService/contextWindow';

export interface RouteOwner {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

export interface RouteTarget {
  /** What an alias or Auto stands for, when the context was already built for it. */
  executionModel?: string;
  model: string;
  /** What the run knows of the model it was started with, the user's own window included. */
  modelFacts?: FrozenModelFacts;
  provider: string;
}

/** Their tokens rotate, so the engine reads and renews them in the provider row. */
const rotating = new Set<string>([ModelProvider.ChatGPT, ModelProvider.SuperGrok]);

const compatible = new Set([...Object.keys(providerRuntimeMap), ModelProvider.VertexAI]);

/** The id of the runtime that serves a provider, which is also what it looks its prices up by. */
const runtimeOf = (provider: string, sdkType?: string) => {
  const runtime = resolveRuntimeProvider(provider, sdkType);
  if (runtime === 'router') return ModelProvider.NewAPI;
  return compatible.has(runtime) ? runtime : ModelProvider.OpenAI;
};

/** The name RouterRuntime has for the runtime that serves a provider. */
export const apiTypeOf = (provider: string, sdkType?: string) => {
  const runtime = runtimeOf(provider, sdkType);
  switch (runtime) {
    case ModelProvider.Azure: {
      return 'azureopenai';
    }
    case ModelProvider.AzureAI: {
      return 'azure';
    }
    default: {
      return runtime;
    }
  }
};

/** What compression and its price comparison read of a model card. */
export const modelCard = async ({ model, modelFacts, provider }: RouteTarget) => {
  const [contextWindowTokens, pricing] = await Promise.all([
    resolveContextWindowTokens({ model, modelFacts, provider }),
    getModelPropertyWithFallback<Pricing | undefined>(model, 'pricing', provider),
  ]);
  return { contextWindowTokens, pricing };
};

/**
 * Whether a model of the platform answers with images. Its router then counts thinking as no answer
 * yet, and so must the engine when such an answer breaks off.
 */
const answersWithImages = async (model: string) => {
  const { loadModels } = await import('@lobechat/business-model-bank/model-config');
  const card = (await loadModels()).find(
    ({ id, providerId }) => id === model && providerId === BRANDING_PROVIDER,
  );
  return Boolean(card?.abilities?.imageOutput);
};

/**
 * What the runtime computes the cost of a call with: the price of the model that runs, not of the
 * alias the user selected. Without a price the usage says no cost.
 */
const priceOf = async (model: string, runtime: string) =>
  JSON.stringify((await getModelPricing(model, runtime)) ?? null);

/**
 * Where a model is called and with which account, in place of the ModelRuntime
 * `initModelRuntimeFromDB` would build. The account leaves this function only
 * encrypted with the deployment key.
 */
export async function buildModelRoute(
  owner: RouteOwner,
  target: RouteTarget,
  metadata: BilledRouteInput['metadata'],
): Promise<ModelRoute> {
  const { db, userId, workspaceId } = owner;
  const { model, provider } = target;
  const card = await modelCard(target);
  const cardJson = JSON.stringify(card);

  if (provider === BRANDING_PROVIDER) {
    const { topicId, trigger, userAgent } = metadata;
    const executionModel =
      target.executionModel ??
      (await resolveExecutionModelId({
        model,
        provider,
        topicId,
        trigger,
        userAgent,
        userId,
        workspaceId,
      }));
    const billed = await resolveBilledRoute({
      metadata,
      model: executionModel,
      operationId: metadata.operationId,
      provider,
      // Access and spending follow what the user selected.
      requestedModel: executionModel === model ? undefined : model,
      topicId,
      userId,
      workspaceId,
    });
    if (billed)
      return create(ModelRouteSchema, {
        ...billed,
        cardJson:
          billed.cardJson ||
          ((await answersWithImages(executionModel))
            ? JSON.stringify({ ...card, imageOutput: true })
            : cardJson),
        // The discounts of a plan come with the answer of the model gateway.
        pricingJson: await priceOf(billed.model, billed.provider),
      });
  }

  // A visitor uses what this server reaches with the account of the creator.
  const relay = metadata.agentShare
    ? undefined
    : await resolveProviderRelay({ ...owner, provider });
  const [row] = await db
    .select({
      id: aiProviders._id,
      keyVaults: aiProviders.keyVaults,
      settings: aiProviders.settings,
    })
    .from(aiProviders)
    .where(
      and(eq(aiProviders.id, provider), buildWorkspaceWhere({ userId, workspaceId }, aiProviders)),
    )
    .limit(1);
  const sdkType = (row?.settings as { sdkType?: string } | null)?.sdkType;
  const runtime = resolveRuntimeProvider(provider, sdkType);
  const apiType = apiTypeOf(provider, sdkType);

  let options: ReturnType<typeof describeProviderConnection>['options'] = {};
  let credential: { providerRowId?: string; sealed?: Uint8Array } = {};
  if (rotating.has(runtime)) {
    credential = { providerRowId: row?.id ?? '' };
  } else {
    // An unreadable key counts as none, and the provider then says so.
    const keyVaults = row?.keyVaults
      ? await KeyVaultsGateKeeper.getUserKeyVaults(row.keyVaults, userId).catch(() => ({}))
      : {};
    const connection = describeProviderConnection(
      provider,
      buildPayloadFromKeyVaults(
        keyVaults as Parameters<typeof buildPayloadFromKeyVaults>[0],
        runtime,
      ),
    );
    options = connection.options;
    // The device calls the model with what it knows itself.
    if (!relay && Object.keys(connection.account).length > 0) {
      const vault = await KeyVaultsGateKeeper.initWithEnvKey();
      credential = { sealed: Buffer.from(await vault.encrypt(JSON.stringify(connection.account))) };
    }
  }

  const optionsJson = JSON.stringify(options);
  return create(ModelRouteSchema, {
    apiType,
    cardJson,
    credential,
    model,
    optionsJson,
    pricingJson: await priceOf(model, runtimeOf(provider, sdkType)),
    provider,
    relay,
    revision: createHash('sha256')
      .update(JSON.stringify([provider, model, apiType, optionsJson]))
      .digest('hex'),
  });
}
