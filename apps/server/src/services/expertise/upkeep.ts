import { TRACING_SCENARIOS } from '@lobechat/const';
import {
  chainExpertiseDeduplication,
  EXPERTISE_DEDUPLICATION_JSON_SCHEMA,
  EXPERTISE_DEDUPLICATION_PROMPT_VERSION,
} from '@lobechat/prompts';
import { EXPERTISE_UNUSED_DAYS, RequestTrigger } from '@lobechat/types';
import debug from 'debug';
import { z } from 'zod';

import { ExpertiseModel } from '@/database/models/expertise';
import { ExpertiseRuleRepository } from '@/database/repositories/expertiseRules';
import type { LobeChatDatabase } from '@/database/type';
import { AiGenerationService } from '@/server/services/aiGeneration';
import { redisService } from '@/server/services/redis';

import { resolveExpertiseModelConfig } from './modelConfig';

const log = debug('lobe-server:expertise-upkeep');

const DAY_IN_MS = 24 * 60 * 60 * 1000;
/** Practices a domain must have seen since a lesson last came up before silence means anything. */
const MIN_RUNS_WITHOUT_USE = 10;
/** A domain is checked for duplicates at most once a night, whatever ingests into it. */
const MERGE_PASS_INTERVAL_MS = 20 * 60 * 60 * 1000;
/** Lessons read in one check, newest first: about 50K tokens at the longest wording. */
const MAX_LESSONS_PER_PASS = 500;
const MAX_WHY_CHARS = 200;
/** A larger set is a theme the model mistook for one judgment; none of it is merged. */
const MAX_GROUP_SIZE = 8;

const DeduplicationSchema = z.object({
  groups: z.array(
    z.object({
      duplicates: z.array(
        z.object({ code: z.string(), instruction: z.string(), nothingLost: z.boolean() }),
      ),
      keep: z.string(),
      sameJudgment: z.string(),
    }),
  ),
});

export interface ExpertiseUpkeepResult {
  /** Lessons folded into another one that already said the same. */
  merged: number;
  /** Lessons archived because practice stopped using them. */
  retired: number;
}

interface MergeCandidate {
  code: string;
  id: string;
}

/**
 * Turns the model's groups into merges that are safe to run: only listed codes, each used once,
 * and never folding away a lesson the user wrote, edited, restored or enforces. When a group
 * holds such a lesson it becomes the one the others fold into, since its wording is theirs.
 */
export const planMerges = (
  groups: z.infer<typeof DeduplicationSchema>['groups'],
  lessons: MergeCandidate[],
  protectedIds: Set<string>,
): { fromId: string; intoId: string }[] => {
  const byCode = new Map(lessons.map((lesson) => [lesson.code, lesson.id]));
  const used = new Set<string>();

  return groups.flatMap((group) => {
    const repeats = group.duplicates.filter(({ nothingLost }) => nothingLost);
    const ids = [...new Set([group.keep, ...repeats.map(({ code }) => code)])].map((code) =>
      byCode.get(code.trim()),
    );
    // An unknown `keep` says nothing about which of the others covers the rest.
    if (!ids[0]) return [];
    const members = ids.filter((id): id is string => Boolean(id) && !used.has(id!));
    if (used.has(ids[0]) || members.length < 2 || members.length > MAX_GROUP_SIZE) return [];

    for (const id of members) used.add(id);
    const intoId = members.find((id) => protectedIds.has(id)) ?? members[0];
    return members
      .filter((id) => id !== intoId && !protectedIds.has(id))
      .map((fromId) => ({ fromId, intoId }));
  });
};

/**
 * Keeps a domain's lessons from only ever growing: folds repeats together and archives what
 * practice has stopped using.
 *
 * Runs unattended rather than proposing each change, because a proposal per repeat would be one
 * more list nobody reads. That is only acceptable while every step can be undone: both leave the
 * lesson in the archive on the rules page, where one click brings it back for good.
 */
export class ExpertiseUpkeepService {
  private readonly model: ExpertiseModel;

  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {
    this.model = new ExpertiseModel(db, userId, workspaceId);
  }

  /** {@link upkeepDomain} for each mounted domain of an agent. */
  upkeepAgent = async (agentId: string) => {
    const bound = await this.model.listDomainsForAgent(agentId);
    return this.upkeepDomains(bound.map(({ domain }) => domain.id));
  };

  /**
   * Never throws: the practice it follows is already recorded, and a domain left untidied tonight
   * is picked up on the next one.
   */
  upkeepDomains = async (domainIds: string[]): Promise<ExpertiseUpkeepResult> => {
    const total: ExpertiseUpkeepResult = { merged: 0, retired: 0 };
    for (const domainId of new Set(domainIds)) {
      // Apart, so a refused model call does not also stop the archiving, which needs no model.
      // Merging goes first: a repeat still in use keeps the lesson it folds into out of the archive.
      try {
        total.merged += await this.mergeDuplicates(domainId);
      } catch (error) {
        console.error('[expertise-upkeep] merging failed for domain %s', domainId, error);
      }
      try {
        total.retired += await this.retireUnused(domainId);
      } catch (error) {
        console.error('[expertise-upkeep] archiving failed for domain %s', domainId, error);
      }
    }
    return total;
  };

  private retireUnused = async (domainId: string) => {
    const retired = await this.model.retireUnusedLessons(domainId, {
      minRuns: MIN_RUNS_WITHOUT_USE,
      unusedSince: new Date(Date.now() - EXPERTISE_UNUSED_DAYS * DAY_IN_MS),
    });
    if (retired.length > 0)
      log(
        'domain %s: archived %d unused: %o',
        domainId,
        retired.length,
        retired.map(({ code }) => code),
      );
    return retired.length;
  };

  private mergeDuplicates = async (domainId: string) => {
    const [domain, active] = await Promise.all([
      this.model.findDomain(domainId),
      this.model.listLessons(domainId),
    ]);
    if (!domain || active.length < 2) return 0;

    // Without Redis there is no record of the last check, and an unbounded one would bill the
    // user for the same list every night.
    const checkedAt = await redisService.agentSignal.getLessonMergePass(domainId);
    if (checkedAt === undefined) return 0;
    const lessons = [...active]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, MAX_LESSONS_PER_PASS);
    const startedAt = new Date();
    if (
      checkedAt &&
      (startedAt.getTime() - checkedAt.getTime() < MERGE_PASS_INTERVAL_MS ||
        lessons[0].createdAt <= checkedAt)
    )
      return 0;

    const ai = new AiGenerationService(this.db, this.userId, this.workspaceId);
    const raw = await ai.generateObject(
      {
        ...chainExpertiseDeduplication({
          domainTitle: domain.title,
          lessons: lessons.map(({ code, sections, title }) => ({
            code,
            title,
            why:
              sections.find((section) => section.key === 'why')?.body.slice(0, MAX_WHY_CHARS) ??
              null,
          })),
        }),
        ...(await resolveExpertiseModelConfig(this.db, this.userId)),
        schema: EXPERTISE_DEDUPLICATION_JSON_SCHEMA,
      },
      {
        metadata: { trigger: RequestTrigger.Expertise },
        tracing: {
          promptVersion: EXPERTISE_DEDUPLICATION_PROMPT_VERSION,
          scenario: TRACING_SCENARIOS.ExpertiseDeduplication,
          schemaName: EXPERTISE_DEDUPLICATION_JSON_SCHEMA.name,
        },
      },
    );
    const { groups } = DeduplicationSchema.parse(raw);
    const merges = planMerges(
      groups,
      lessons,
      new Set(await this.model.listProtectedLessonIds(domainId)),
    );

    const repository = new ExpertiseRuleRepository(this.db, this.userId, this.workspaceId);
    let merged = 0;
    for (const { fromId, intoId } of merges) {
      if (await repository.mergeRules(fromId, intoId, { changedBy: 'system' })) merged += 1;
    }
    // The time the list was read, so a lesson learned during the check is seen by the next one.
    await redisService.agentSignal.setLessonMergePass(domainId, startedAt);
    log('domain %s: %d of %d lessons folded into another', domainId, merged, lessons.length);
    return merged;
  };
}
