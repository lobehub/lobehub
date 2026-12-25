import { RequestTrigger } from '@lobechat/types';
import debug from 'debug';

import { UserModel } from '@/database/models/user';
import {
  filterPersonaDueUserIds,
  listPersonaSourceMemories,
  type PersonaSourceLayer,
  type PersonaSourceMemory,
} from '@/database/models/userMemory/autoMemory';
import { UserPersonaModel } from '@/database/models/userMemory/persona';
import type { LobeChatDatabase } from '@/database/type';

import { applyPersonaEdits, labelPersona, type PersonaSectionEdit } from './personaSections';
import { PERSONA_SCHEMA, PERSONA_SYSTEM } from './prompts';
import { getAutoMemoryRuntime } from './runtime';

const log = debug('lobe-server:memory:auto:persona');

const DAY = 24 * 60 * 60_000;
/** Once a week. Half a day short of it, so a nightly schedule lands on day 7 and not on day 8. */
const UPDATE_INTERVAL_MS = 6.5 * DAY;
/** A first persona is written as soon as there is this much to go on. */
const MIN_MEMORIES = 5;
const MODEL_TIMEOUT_MS = 120_000;
const MAX_MEMORY_CHARS = 400;

const SOURCE_LIMITS: Record<PersonaSourceLayer, number> = {
  activity: 10,
  context: 15,
  identity: 50,
  preference: 30,
};
const LAYER_TITLES: Record<PersonaSourceLayer, string> = {
  activity: '重要事件',
  context: '事项',
  identity: '身份与人物',
  preference: '偏好',
};

/** Of the given users, those whose persona should be written or updated now. */
export const filterPersonaDue = (db: LobeChatDatabase, userIds: string[], now = new Date()) =>
  filterPersonaDueUserIds(db, userIds, {
    minMemories: MIN_MEMORIES,
    updatedBefore: new Date(now.getTime() - UPDATE_INTERVAL_MS),
  });

const isNew = (memory: PersonaSourceMemory, since?: Date) =>
  !!since && (memory.createdAt > since || memory.lastSeenAt > since);

export const renderSourceMemories = (memories: PersonaSourceMemory[], since?: Date) =>
  (Object.keys(LAYER_TITLES) as PersonaSourceLayer[])
    .map((layer) => {
      const lines = memories
        .filter((memory) => memory.layer === layer)
        .map((memory) => {
          const marks = [
            isNew(memory, since) && '新',
            memory.lastSeenAt.toISOString().slice(0, 10),
          ];
          const text = [memory.title, memory.content?.slice(0, MAX_MEMORY_CHARS)];
          return `- [${marks.filter(Boolean).join(' ')}] ${text.filter(Boolean).join('：')}`;
        });
      return lines.length > 0 ? `${LAYER_TITLES[layer]}：\n${lines.join('\n')}` : '';
    })
    .filter(Boolean)
    .join('\n\n');

/** Keeps what the model returned in the expected shape. */
export const parsePersonaUpdate = (result: unknown) => {
  const update = result as
    { sections?: unknown; summary?: unknown; tagline?: unknown } | null | undefined;
  // An answer without the list is a failed call, not a persona with nothing to change.
  if (!Array.isArray(update?.sections)) throw new Error('Persona update returned no sections list');

  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  return {
    sections: update.sections.map((section): PersonaSectionEdit => ({
      content: text(section?.content),
      heading: text(section?.heading),
      target: text(section?.target),
    })),
    summary: text(update.summary),
    tagline: text(update.tagline),
  };
};

export type AutoPersonaResult =
  | { status: 'completed'; version: number }
  | { error: string; status: 'failed' }
  /** `not-due`: updated lately, or nothing new. `changed`: the user changed it meanwhile. */
  | { reason: 'changed' | 'no-memories' | 'not-due'; status: 'skipped' }
  /** Looked at, and what it says still holds. */
  | { status: 'unchanged' };

/** Keeps one user's persona, the text every new conversation starts from, up to date. */
export class AutoPersonaService {
  private readonly db: LobeChatDatabase;
  private readonly userId: string;
  private readonly personaModel: UserPersonaModel;

  constructor(db: LobeChatDatabase, userId: string) {
    this.db = db;
    this.userId = userId;
    this.personaModel = new UserPersonaModel(db, userId);
  }

  /**
   * Never throws for a failed call: the persona stays due, so the next night tries again, and one
   * failure does not cost several more calls in immediate retries.
   */
  async update({ force = false }: { force?: boolean } = {}): Promise<AutoPersonaResult> {
    // Checked again here: a run delivered twice must not write twice.
    if (!force && (await filterPersonaDue(this.db, [this.userId])).length === 0)
      return { reason: 'not-due', status: 'skipped' };

    try {
      return await this.write();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[memory-auto] persona of ${this.userId} failed: ${message}`);
      return { error: message.slice(0, 500), status: 'failed' };
    }
  }

  private async write(): Promise<AutoPersonaResult> {
    const [base, memories] = await Promise.all([
      this.personaModel.getLatestPersonaDocument(),
      listPersonaSourceMemories(this.db, this.userId, SOURCE_LIMITS),
    ]);
    if (memories.length === 0) return { reason: 'no-memories', status: 'skipped' };

    const persona = base?.persona?.trim() ? base.persona : '';
    const since = persona ? base?.updatedAt : undefined;
    const [{ billing, model, runtime }, { preferredReplyLanguage }] = await Promise.all([
      getAutoMemoryRuntime(this.db, this.userId),
      UserModel.getInfoForAIGeneration(this.db, this.userId),
    ]);
    const language = persona
      ? '与现有画像使用同一种语言'
      : preferredReplyLanguage || '与多数记忆使用同一种语言';

    const result = await runtime.generateObject(
      {
        messages: [
          { content: PERSONA_SYSTEM, role: 'system' },
          {
            content: [
              `今天：${new Date().toISOString().slice(0, 10)}`,
              `现有画像：\n${persona ? labelPersona(persona) : '（还没有画像）'}`,
              ...(persona && base?.tagline ? [`现有 tagline：${base.tagline}`] : []),
              `记忆：\n${renderSourceMemories(memories, since)}`,
              `书写语言：${language}`,
            ].join('\n\n'),
            role: 'user',
          },
        ] as never,
        model,
        schema: PERSONA_SCHEMA as never,
      },
      {
        metadata: { ...billing, trigger: RequestTrigger.Memory },
        signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
      },
    );

    const update = parsePersonaUpdate(result);
    const next = update.sections.length > 0 ? applyPersonaEdits(persona, update.sections) : persona;
    if (!next.trim()) throw new Error('Persona update left an empty persona');
    log('%s: %d section edits', this.userId, update.sections.length);

    // A tagline alone is no reason for a version: it follows the text.
    if (base && next.trim() === persona.trim()) {
      await this.personaModel.confirmVersion(base);
      return { status: 'unchanged' };
    }

    const document = await this.personaModel.replaceVersion(base, {
      capturedAt: new Date(),
      diffPersona: update.summary || undefined,
      editedBy: 'agent',
      memoryIds: memories.filter((m) => !since || isNew(m, since)).map((m) => m.id),
      persona: next,
      tagline: update.tagline || undefined,
    });
    return document
      ? { status: 'completed', version: document.version }
      : { reason: 'changed', status: 'skipped' };
  }
}
