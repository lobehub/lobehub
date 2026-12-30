import { BRANDING_PROVIDER, ENABLE_BUSINESS_FEATURES } from '@lobechat/business-const';
import { DEFAULT_USER_MEMORY_EMBEDDING_MODEL_ITEM } from '@lobechat/const';
import { MemorySourceType, RequestTrigger } from '@lobechat/types';
import debug from 'debug';

import { type AutoMemoryTopic, TopicModel } from '@/database/models/topic';
import { UserMemoryModel } from '@/database/models/userMemory';
import type { LobeChatDatabase } from '@/database/type';
import { getServerDefaultFilesConfig } from '@/server/globalConfig';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';
import { ActivityTypeEnum, LayersEnum, MergeStrategyEnum, TypesEnum } from '@/types/userMemory';

import { embedUserMemoryTexts } from '../embedding';
import {
  AUTO_MEMORY_LAYERS,
  EXTRACT_SCHEMA,
  EXTRACT_SYSTEM,
  type ExtractedMemory,
} from './prompts';
import { getAutoMemoryRuntime } from './runtime';

const log = debug('lobe-server:memory:auto');

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** A conversation is read once it has been quiet for this long. */
const IDLE_MS = 30 * MINUTE;
/** How far back a newly entitled user's history is read. */
const HISTORY_MS = 90 * DAY;
/** Shorter conversations hardly ever hold something about the user. */
const MIN_USER_MESSAGES = 3;
/** Conversations one run reads for one user; an hourly run works through a backlog over days. */
export const TOPICS_PER_RUN = 10;
/** A conversation that keeps failing is left alone until it gets new messages. */
const MAX_ATTEMPTS = 3;

const MAX_MEMORIES = 4;
const MAX_USER_CHARS = 4000;
const MAX_ASSISTANT_CHARS = 1500;
const MAX_TRANSCRIPT_CHARS = 120_000;
const MODEL_TIMEOUT_MS = 90_000;

const KNOWN_IDENTITIES = 30;
const KNOWN_PREFERENCES = 15;
const KNOWN_CONTEXTS = 8;
const KNOWN_ACTIVITIES = 5;

interface TranscriptMessage {
  content: string | null;
  createdAt: Date;
  id: string;
  role: string;
}

/** Both sides' text, each message shortened, keeping the newest part of a very long conversation. */
export const buildTranscript = (messages: TranscriptMessage[]) => {
  const lines: string[] = [];
  let size = 0;
  for (const message of [...messages].reverse()) {
    const content = message.content?.trim();
    if (!content) continue;
    const limit = message.role === 'user' ? MAX_USER_CHARS : MAX_ASSISTANT_CHARS;
    const line = `[${message.role}] ${content.slice(0, limit)}`;
    if (size + line.length > MAX_TRANSCRIPT_CHARS) break;
    lines.push(line);
    size += line.length;
  }
  return lines.reverse().join('\n\n');
};

interface ReplaceableMemory {
  content: string | null;
  id: string;
  layer: 'identity' | 'preference';
}

interface KnownMemories {
  /** Label shown to the model → the stored entry it may rewrite. */
  replaceable: Map<string, ReplaceableMemory>;
  text: string;
}

const line = (label: string, title?: string | null, body?: string | null) =>
  `${label} ${[title, body?.slice(0, 200)].filter(Boolean).join('：')}`;

/** Keep what the model returned in the expected shape; anything else is dropped. */
export const parseExtracted = (result: unknown): ExtractedMemory[] => {
  const memories = (result as { memories?: unknown } | undefined)?.memories;
  // An answer without the list is a failed call, not a conversation with nothing to remember.
  if (!Array.isArray(memories)) throw new Error('Memory extraction returned no memories list');

  return memories
    .filter(
      (m): m is ExtractedMemory =>
        AUTO_MEMORY_LAYERS.includes(m?.layer) && !!m.title?.trim?.() && !!m.content?.trim?.(),
    )
    .map((m) => ({
      content: m.content.trim(),
      layer: m.layer,
      replaces: typeof m.replaces === 'string' ? m.replaces.trim() : '',
      title: m.title.trim(),
    }))
    .slice(0, MAX_MEMORIES);
};

export type AutoMemoryTopicResult =
  | { created: number; status: 'completed'; updated: number }
  | { error: string; status: 'failed' }
  | { status: 'skipped' };

/** Turns one user's finished conversations into memories, one model call per conversation. */
export class AutoMemoryService {
  private readonly db: LobeChatDatabase;
  private readonly userId: string;
  // workspace-audit: intentionally personal-scoped. Memory follows the person into every space,
  // so only personal conversations feed it.
  private readonly topicModel: TopicModel;
  private readonly memoryModel: UserMemoryModel;

  constructor(db: LobeChatDatabase, userId: string) {
    this.db = db;
    this.userId = userId;
    this.topicModel = new TopicModel(db, userId);
    this.memoryModel = new UserMemoryModel(db, userId);
  }

  listTopics(now: Date): Promise<AutoMemoryTopic[]> {
    return this.topicModel.listTopicsForAutoMemory({
      activeAfter: new Date(now.getTime() - HISTORY_MS),
      idleBefore: new Date(now.getTime() - IDLE_MS),
      limit: TOPICS_PER_RUN,
      minUserMessages: MIN_USER_MESSAGES,
    });
  }

  /**
   * Reads one conversation. Never throws for a failed call: the failure is recorded on the topic
   * and the next run tries again, up to {@link MAX_ATTEMPTS} times, so one bad conversation
   * neither stops the user's others nor is retried forever.
   */
  async processTopic(topic: AutoMemoryTopic, listedAt: Date): Promise<AutoMemoryTopicResult> {
    const claim = await this.topicModel.claimAutoMemoryTopic(topic, listedAt);
    if (!claim) return { status: 'skipped' };

    const covered = { lastMessageAt: topic.lastMessageAt, lastRunAt: listedAt.toISOString() };
    try {
      const { created, messageCount, updated } = await this.extract(topic);
      await this.topicModel.settleAutoMemoryTopic(
        topic.id,
        { ...covered, messageCount, processedMemoryCount: created + updated },
        'completed',
      );
      return { created, status: 'completed', updated };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failedAttempts = (claim.previous.failedAttempts ?? 0) + 1;
      const giveUp = failedAttempts >= MAX_ATTEMPTS;
      console.error(`[memory-auto] topic ${topic.id} attempt ${failedAttempts} failed: ${message}`);
      await this.topicModel.settleAutoMemoryTopic(
        topic.id,
        giveUp
          ? { ...covered, error: message.slice(0, 500) }
          : { ...claim.previous, error: message.slice(0, 500), failedAttempts },
        'failed',
      );
      return { error: message, status: 'failed' };
    }
  }

  private async extract(topic: AutoMemoryTopic) {
    const messages = await this.topicModel.listAutoMemoryMessages(topic.id);
    const transcript = buildTranscript(messages);
    const userText = messages
      .filter((m) => m.role === 'user')
      .map((m) => m.content?.trim().slice(0, 500))
      .filter(Boolean)
      .join('\n');

    const [{ billing, model, runtime }, known] = await Promise.all([
      getAutoMemoryRuntime(this.db, this.userId),
      this.listKnownMemories(userText),
    ]);

    const result = await runtime.generateObject(
      {
        messages: [
          { content: EXTRACT_SYSTEM, role: 'system' },
          {
            content: [
              `已有记忆：\n${known.text || '（无）'}`,
              `对话日期：${topic.lastMessageAt.slice(0, 10)}`,
              `对话：\n${transcript}`,
            ].join('\n\n'),
            role: 'user',
          },
        ] as never,
        model,
        schema: EXTRACT_SCHEMA as never,
      },
      {
        metadata: { ...billing, topicId: topic.id, trigger: RequestTrigger.Memory },
        signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
      },
    );
    const memories = parseExtracted(result);
    log('%s %s: %d memories', this.userId, topic.id, memories.length);

    // Embed everything before the first write, so a failed embedding leaves nothing half saved
    // for the retry to duplicate.
    const vectors = await this.embed(memories.map((m) => m.content));
    let created = 0;
    let updated = 0;
    for (const [index, memory] of memories.entries()) {
      const target = known.replaceable.get(memory.replaces);
      const rewrites =
        target?.layer === memory.layer &&
        (await this.update(target, memory, vectors[index], topic));
      if (rewrites) updated += 1;
      else {
        await this.create(memory, vectors[index], topic);
        created += 1;
      }
    }
    return { created, messageCount: messages.length, updated };
  }

  /** What is already stored about the things this conversation touches. */
  private async listKnownMemories(userText: string): Promise<KnownMemories> {
    const [embedding] = await this.embed([userText]);
    const [identities, preferences, contexts, activities] = await Promise.all([
      this.memoryModel.getAllIdentities(),
      this.memoryModel.searchPreferences({ embedding, limit: KNOWN_PREFERENCES }),
      this.memoryModel.searchContexts({ embedding, limit: KNOWN_CONTEXTS }),
      this.memoryModel.searchActivities({ embedding, limit: KNOWN_ACTIVITIES }),
    ]);

    const replaceable: KnownMemories['replaceable'] = new Map();
    const lines: string[] = [];
    for (const [i, item] of identities.slice(0, KNOWN_IDENTITIES).entries()) {
      replaceable.set(`I${i + 1}`, {
        content: item.description,
        id: item.id,
        layer: 'identity',
      });
      lines.push(line(`[I${i + 1}]`, item.role, item.description));
    }
    for (const [i, item] of preferences.entries()) {
      replaceable.set(`P${i + 1}`, {
        content: item.conclusionDirectives,
        id: item.id,
        layer: 'preference',
      });
      lines.push(line(`[P${i + 1}]`, null, item.conclusionDirectives));
    }
    // No label: new progress on a matter is stored as its own entry, and the nightly
    // consolidation files it under the matter it belongs to.
    for (const item of contexts) lines.push(line('-', item.title, item.now ?? item.description));
    for (const item of activities) lines.push(line('-', null, item.narrative));

    return { replaceable, text: lines.join('\n') };
  }

  private async embed(input: string[]): Promise<(number[] | undefined)[]> {
    if (!input.some((text) => text.trim())) return input.map(() => undefined);
    const { model, provider } =
      getServerDefaultFilesConfig().embeddingModel || DEFAULT_USER_MEMORY_EMBEDDING_MODEL_ITEM;
    const runtime = await initModelRuntimeFromDB(
      this.db,
      this.userId,
      ENABLE_BUSINESS_FEATURES ? BRANDING_PROVIDER : provider,
    );
    return embedUserMemoryTexts({
      input,
      model,
      runtime,
      source: 'memory:auto',
      userId: this.userId,
    });
  }

  private metadata(layer: LayersEnum, topic: AutoMemoryTopic) {
    return {
      extractor: 'auto',
      layer,
      source: MemorySourceType.ChatTopic,
      sourceId: topic.id,
    };
  }

  private async create(
    { content, layer, title }: ExtractedMemory,
    vector: number[] | undefined,
    topic: AutoMemoryTopic,
  ) {
    const capturedAt = new Date(topic.lastMessageAt);
    const metadata = this.metadata(layer as LayersEnum, topic);
    const base = {
      capturedAt,
      details: '',
      summary: content,
      summaryEmbedding: vector,
      title,
    };

    switch (layer) {
      case 'identity': {
        await this.memoryModel.addIdentityEntry({
          base: {
            capturedAt,
            memoryCategory: 'people',
            memoryLayer: LayersEnum.Identity,
            memoryType: TypesEnum.People,
            metadata,
            summary: content,
            summaryVector1024: vector,
            title,
          },
          identity: { capturedAt, description: content, descriptionVector: vector, metadata },
        });
        return;
      }
      case 'preference': {
        await this.memoryModel.createPreferenceMemory({
          ...base,
          memoryLayer: LayersEnum.Preference,
          memoryType: TypesEnum.Preference,
          preference: {
            capturedAt,
            conclusionDirectives: content,
            conclusionDirectivesVector: vector ?? null,
            metadata,
            scorePriority: null,
            suggestions: null,
            tags: null,
            type: null,
          },
        });
        return;
      }
      case 'context': {
        await this.memoryModel.createContextMemory({
          ...base,
          context: {
            associatedObjects: [],
            associatedSubjects: [],
            capturedAt,
            currentStatus: null,
            description: content,
            descriptionVector: vector ?? null,
            metadata,
            scoreImpact: null,
            scoreUrgency: null,
            tags: null,
            title,
            type: null,
          },
          memoryLayer: LayersEnum.Context,
          memoryType: TypesEnum.Context,
        });
        return;
      }
      case 'activity': {
        await this.memoryModel.createActivityMemory({
          ...base,
          activity: {
            associatedLocations: [],
            associatedObjects: [],
            associatedSubjects: [],
            capturedAt,
            endsAt: null,
            feedback: null,
            feedbackVector: null,
            metadata,
            narrative: content,
            narrativeVector: vector ?? null,
            notes: null,
            startsAt: null,
            status: 'pending',
            tags: null,
            timezone: null,
            type: ActivityTypeEnum.Event,
          },
          memoryLayer: LayersEnum.Activity,
          memoryType: TypesEnum.Event,
        });
      }
    }
  }

  /** Rewrites a stored fact or preference this conversation changed; `false` when it is gone. */
  private update(
    target: ReplaceableMemory,
    { content, title }: ExtractedMemory,
    vector: number[] | undefined,
    topic: AutoMemoryTopic,
  ): Promise<boolean> {
    // The entry keeps the source it came from; these name the conversation that changed it and
    // keep the wording it replaced, so a wrong rewrite can be put back.
    const metadata = { previousContent: target.content, updatedBySourceId: topic.id };
    const base = {
      capturedAt: new Date(topic.lastMessageAt),
      metadata,
      summary: content,
      summaryVector1024: vector ?? null,
      title,
    };

    if (target.layer === 'preference')
      return this.memoryModel.updatePreferenceEntry({
        base,
        preference: {
          conclusionDirectives: content,
          conclusionDirectivesVector: vector ?? null,
          metadata,
        },
        preferenceId: target.id,
      });

    return this.memoryModel.updateIdentityEntry({
      base,
      identity: { description: content, descriptionVector: vector ?? null, metadata },
      identityId: target.id,
      mergeStrategy: MergeStrategyEnum.Replace,
      preserveOmittedFields: true,
    });
  }
}
