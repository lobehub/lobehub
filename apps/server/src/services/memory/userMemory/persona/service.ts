import { documents, userMemories } from '@lobechat/database/schemas';
import { type UserPersonaExtractionResult } from '@lobechat/memory-user-memory';
import {
  RetrievalUserMemoryContextProvider,
  RetrievalUserMemoryIdentitiesProvider,
  UserPersonaExtractor,
} from '@lobechat/memory-user-memory';
import type {
  UserPersonaDocument,
  UserPersonaDocumentHistory,
  UserServiceModelConfig,
} from '@lobechat/types';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';

import { getBusinessModelRuntimeHooks } from '@/business/server/model-runtime';
import { UserModel } from '@/database/models/user';
import { UserMemoryModel } from '@/database/models/userMemory';
import { UserPersonaModel } from '@/database/models/userMemory/persona';
import { AiInfraRepos } from '@/database/repositories/aiInfra';
import { type LobeChatDatabase } from '@/database/type';
import { visibleMemoryState } from '@/database/utils/memoryVisibility';
import { notTrashed } from '@/database/utils/softDelete';
import { type MemoryAgentConfig } from '@/server/globalConfig/parseMemoryExtractionConfig';
import { parseMemoryExtractionConfig } from '@/server/globalConfig/parseMemoryExtractionConfig';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { getUserScopedAiProviderRuntimeState } from '@/server/services/aiProviderAccess';
import { getAutoMemoryRuntime } from '@/server/services/memory/userMemory/auto/runtime';
import {
  type ProviderKeyVaultMap,
  type RuntimeResolveOptions,
} from '@/server/services/memory/userMemory/extract';
import { resolveRuntimeAgentConfig } from '@/server/services/memory/userMemory/extract';
import { LayersEnum } from '@/types/userMemory';
import { trimBasedOnBatchProbe } from '@/utils/chunkers';

import { PersonaDocumentService } from './document';

/** Minimum interval between automatic persona refreshes once a persona exists. */
export const AUTO_PERSONA_UPDATE_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

export const USER_EDIT_PRESERVATION_NOTE =
  'The user recently edited or restored this persona themselves. Preserve their wording, structure, and self-described details; only weave in genuinely new facts from recent memories without overwriting or contradicting user-authored statements.';

const PERSONA_ACTIVITY_LIMIT = 10;
const PERSONA_CONTEXT_LIMIT = 15;
const PERSONA_PREFERENCE_LIMIT = 20;
const PERSONA_MEMORY_IDS_LIMIT = 50;

export type AutoPersonaEligibility =
  | { eligible: false; reason: 'no_memories' | 'no_new_memories' | 'recently_updated' }
  | { eligible: true; mode: 'cold_start' | 'weekly_refresh'; preserveUserEdits: boolean };

interface UserPersonaAgentPayload {
  /** Platform-paid automatic run using the deployment's locked memory writer model. */
  automatic?: boolean;
  existingPersona?: string | null;
  language?: string;
  memoryIds?: string[];
  metadata?: Record<string, unknown>;
  /** Workflow or operation id attributed on the `document_histories` entry. */
  operationId?: string;
  personaNotes?: string;
  recentEvents?: string;
  retrievedMemories?: string;
  sourceIds?: string[];
  userId: string;
  username?: string;
  userProfile?: string;
}

interface UserPersonaAgentResult {
  agentResult: UserPersonaExtractionResult;
  backingDocumentId?: string;
  diff?: UserPersonaDocumentHistory;
  document: UserPersonaDocument;
  historyId?: string;
}

const resolvePositiveInteger = (value?: number) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;

  return Math.floor(value);
};

const normalizeProvider = (provider: string) => provider.toLowerCase();

export class UserPersonaService {
  private readonly preferredLanguage?: string;
  private readonly db: LobeChatDatabase;
  private readonly agentConfig: MemoryAgentConfig;
  private readonly preferredModels?: string[];
  private readonly preferredProviders?: string[];

  constructor(db: LobeChatDatabase) {
    const {
      agentPersonaWriter,
      agentPersonaWriterPreferredModels,
      agentPersonaWriterPreferredProviders,
    } = parseMemoryExtractionConfig();

    this.db = db;
    this.preferredLanguage = agentPersonaWriter.language;
    this.agentConfig = agentPersonaWriter;
    this.preferredModels = agentPersonaWriterPreferredModels;
    this.preferredProviders = agentPersonaWriterPreferredProviders;
  }

  private async resolveAgentConfig(userId: string): Promise<MemoryAgentConfig> {
    const userModel = new UserModel(this.db, userId);
    const settings = await userModel.getUserSettings();
    const userMemoryPersonaWriter = (
      settings?.systemAgent as Partial<UserServiceModelConfig> | undefined
    )?.userMemoryPersonaWriter;
    const provider = userMemoryPersonaWriter?.provider || this.agentConfig.provider;
    const shouldInheritCredentials =
      !userMemoryPersonaWriter?.provider ||
      normalizeProvider(userMemoryPersonaWriter.provider) ===
        normalizeProvider(this.agentConfig.provider || 'openai');

    return {
      apiKey: shouldInheritCredentials ? this.agentConfig.apiKey : undefined,
      baseURL: shouldInheritCredentials ? this.agentConfig.baseURL : undefined,
      contextLimit:
        resolvePositiveInteger(userMemoryPersonaWriter?.contextLimit) ??
        this.agentConfig.contextLimit,
      language: this.agentConfig.language,
      model: userMemoryPersonaWriter?.model || this.agentConfig.model,
      provider,
    };
  }

  async composeWriting(payload: UserPersonaAgentPayload): Promise<UserPersonaAgentResult> {
    let model: string;
    let runtime;
    let billing: Record<string, unknown> | undefined;

    if (payload.automatic) {
      ({ billing, model, runtime } = await getAutoMemoryRuntime(this.db, payload.userId));
    } else {
      const agentConfig = await this.resolveAgentConfig(payload.userId);
      // workspace-audit: intentionally personal-scoped (no workspaceId). Persona is a
      // purely user-level feature with no workspace concept; the payload carries no
      // workspaceId, so provider config is resolved against the user's personal scope.
      const aiInfraRepos = new AiInfraRepos(this.db, payload.userId, {});
      const runtimeState = await getUserScopedAiProviderRuntimeState(
        payload.userId,
        () => aiInfraRepos.getAiProviderRuntimeState(KeyVaultsGateKeeper.getUserKeyVaults),
        { throwOnUnresolvedAccess: true },
      );
      const providerId = await AiInfraRepos.tryMatchingProviderFrom(runtimeState, {
        fallbackProvider: agentConfig.provider,
        label: 'persona writer',
        modelId: agentConfig.model,
        preferredModels: this.preferredModels,
        preferredProviders: this.preferredProviders,
      });

      const normalizedRuntimeConfig = Object.fromEntries(
        Object.entries(runtimeState.runtimeConfig || {}).map(([provider, config]) => [
          provider.toLowerCase(),
          config,
        ]),
      );

      const keyVaults: ProviderKeyVaultMap = Object.entries(normalizedRuntimeConfig).reduce(
        (acc, [provider, config]) => {
          if (provider !== providerId) return acc;

          acc[provider] = config?.keyVaults;
          return acc;
        },
        {} as ProviderKeyVaultMap,
      );

      const hooks = getBusinessModelRuntimeHooks(payload.userId, 'lobehub');

      model = agentConfig.model;
      runtime = await resolveRuntimeAgentConfig(
        agentConfig,
        keyVaults,
        {
          fallback: {
            apiKey: agentConfig.apiKey,
            baseURL: agentConfig.baseURL,
          },
          preferred: { providerIds: [providerId] },
          userId: payload.userId,
        } satisfies RuntimeResolveOptions,
        hooks,
      );
    }

    const personaModel = new UserPersonaModel(this.db, payload.userId);
    const lastDocument = await personaModel.getLatestPersonaDocument();
    const existingPersonaBaseline = payload.existingPersona ?? lastDocument?.persona;

    const extractor = new UserPersonaExtractor({
      agent: 'user-persona',
      model,
      modelRuntime: runtime,
    });

    const callMetadata =
      billing || payload.operationId
        ? {
            ...billing,
            ...(payload.operationId ? { personaRunId: payload.operationId } : {}),
          }
        : undefined;

    const agentResult = await extractor.toolCall({
      existingPersona: existingPersonaBaseline || undefined,
      language: payload.language || this.preferredLanguage,
      metadata: callMetadata,
      personaNotes: payload.personaNotes,
      recentEvents: payload.recentEvents,
      retrievedMemories: payload.retrievedMemories,
      userProfile: payload.userProfile,
      username: payload.username,
    });

    const personaDocumentService = new PersonaDocumentService(this.db, payload.userId);
    const persisted = await personaDocumentService.savePersona({
      capturedAt: new Date(),
      diffPersona: agentResult.diff ?? undefined,
      editedBy: 'agent',
      memoryIds: payload.memoryIds ?? agentResult.memoryIds ?? undefined,
      metadata: payload.metadata ?? undefined,
      operationId: payload.operationId,
      persona: agentResult.persona,
      reasoning: agentResult.reasoning ?? undefined,
      saveSource: 'llm_call',
      snapshot: agentResult.persona,
      sourceIds: payload.sourceIds ?? agentResult.sourceIds ?? undefined,
      tagline: agentResult.tagline ?? undefined,
    });

    return { agentResult, ...persisted };
  }
}

/**
 * Decides whether an automatic persona refresh should run for `userId`:
 * - Users with no visible memories are skipped so we never fabricate an empty persona.
 * - Users without a persona yet cold-start immediately without waiting a week.
 * - Users with an existing persona refresh at most once every 7 days and only when
 *   visible memories changed since the last persona update.
 * - Manual/restored user edits carry a preservation note on the next eligible refresh.
 */
export const evaluateAutoPersonaEligibility = async (
  db: LobeChatDatabase,
  userId: string,
  options?: { force?: boolean; now?: Date },
): Promise<AutoPersonaEligibility> => {
  const now = options?.now ?? new Date();
  const latestMemoryExpr = sql<Date>`GREATEST(${userMemories.updatedAt}, ${userMemories.capturedAt})`;

  const [latestMemoryRow, latestPersona] = await Promise.all([
    db
      .select({ latestAt: latestMemoryExpr })
      .from(userMemories)
      .where(
        and(
          eq(userMemories.userId, userId),
          notTrashed(userMemories.isDeleted),
          visibleMemoryState(userMemories.state),
        ),
      )
      .orderBy(desc(latestMemoryExpr))
      .limit(1),
    new UserPersonaModel(db, userId).getLatestPersonaDocument(),
  ]);

  const latestMemoryAtRaw = latestMemoryRow[0]?.latestAt;
  const latestMemoryAt =
    latestMemoryAtRaw instanceof Date
      ? latestMemoryAtRaw
      : latestMemoryAtRaw
        ? new Date(latestMemoryAtRaw)
        : undefined;

  if (!latestMemoryAt) {
    return { eligible: false, reason: 'no_memories' };
  }

  if (!latestPersona || !latestPersona.persona?.trim()) {
    return { eligible: true, mode: 'cold_start', preserveUserEdits: false };
  }

  const personaDocumentService = new PersonaDocumentService(db, userId);
  const { lastEditedAt, lastEditedByUser } =
    await personaDocumentService.getEditAttribution(latestPersona);

  if (!options?.force) {
    if (now.getTime() - lastEditedAt.getTime() < AUTO_PERSONA_UPDATE_INTERVAL_MS) {
      return { eligible: false, reason: 'recently_updated' };
    }

    if (latestMemoryAt.getTime() <= lastEditedAt.getTime()) {
      return { eligible: false, reason: 'no_new_memories' };
    }
  }

  return { eligible: true, mode: 'weekly_refresh', preserveUserEdits: lastEditedByUser };
};

export const buildUserPersonaJobInput = async (
  db: LobeChatDatabase,
  userId: string,
  options?: { preserveUserEdits?: boolean },
) => {
  const personaModel = new UserPersonaModel(db, userId);
  const latestPersona = await personaModel.getLatestPersonaDocument();
  let existingPersona = latestPersona?.persona || undefined;

  if (latestPersona?.documentId) {
    const [backingDoc] = await db
      .select({ content: documents.content })
      .from(documents)
      .where(
        and(
          eq(documents.id, latestPersona.documentId),
          eq(documents.userId, userId),
          isNull(documents.workspaceId),
        ),
      )
      .limit(1);
    if (backingDoc?.content?.trim()) {
      existingPersona = backingDoc.content;
    }
  }

  const { agentPersonaWriter } = parseMemoryExtractionConfig();
  const userModel = new UserModel(db, userId);
  const settings = await userModel.getUserSettings();
  const userMemoryPersonaWriter = (
    settings?.systemAgent as Partial<UserServiceModelConfig> | undefined
  )?.userMemoryPersonaWriter;
  const personaContextLimit =
    resolvePositiveInteger(userMemoryPersonaWriter?.contextLimit) ??
    agentPersonaWriter.contextLimit;

  const userMemoryModel = new UserMemoryModel(db, userId);

  const [identities, activities, contexts, preferences, memories] = await Promise.all([
    userMemoryModel.getAllIdentitiesWithMemory(),
    userMemoryModel.listMemories({ layer: LayersEnum.Activity, pageSize: PERSONA_ACTIVITY_LIMIT }),
    userMemoryModel.listMemories({ layer: LayersEnum.Context, pageSize: PERSONA_CONTEXT_LIMIT }),
    userMemoryModel.listMemories({
      layer: LayersEnum.Preference,
      pageSize: PERSONA_PREFERENCE_LIMIT,
    }),
    db.query.userMemories.findMany({
      limit: PERSONA_MEMORY_IDS_LIMIT,
      orderBy: [desc(userMemories.capturedAt)],
      where: and(
        eq(userMemories.userId, userId),
        notTrashed(userMemories.isDeleted),
        visibleMemoryState(userMemories.state),
      ),
    }),
  ]);

  const contextProvider = new RetrievalUserMemoryContextProvider({
    retrievedMemories: {
      activities: activities.map((a) => a.activity),
      contexts: contexts.map((c) => c.context),
      preferences: preferences.map((p) => p.preference),
    },
  });

  const identityProvider = new RetrievalUserMemoryIdentitiesProvider({
    retrievedIdentities: identities.map((i) => ({
      ...i,
      layer: LayersEnum.Identity,
    })),
  });

  const [recentMemoriesContext, allIdentitiesContext] = await Promise.all([
    contextProvider.buildContext(userId, 'user-persona-memories'),
    identityProvider.buildContext(userId, 'user-persona-memories-identities'),
  ]);

  const rawContext = [recentMemoriesContext.context, allIdentitiesContext.context]
    .filter(Boolean)
    .join('\n\n');

  const trimmedContext = rawContext
    ? await trimBasedOnBatchProbe(rawContext, personaContextLimit)
    : '';
  const assembledContext = trimmedContext?.trim();

  return {
    existingPersona,
    memoryIds: memories.map((m) => m.id),
    ...(options?.preserveUserEdits ? { personaNotes: USER_EDIT_PRESERVATION_NOTE } : {}),
    retrievedMemories: assembledContext || undefined,
  };
};
