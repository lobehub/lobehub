import { TRACING_SCENARIOS } from '@lobechat/const';
import {
  chainExpertiseDeduplication,
  EXPERTISE_DEDUPLICATION_JSON_SCHEMA,
  EXPERTISE_DEDUPLICATION_PROMPT_VERSION,
} from '@lobechat/prompts';
import {
  EXPERTISE_UNUSED_DAYS,
  type ExpertiseLessonSection,
  type ExpertiseLessonSectionKey,
  RequestTrigger,
} from '@lobechat/types';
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
/** Lessons read in one check, newest first. */
const MAX_LESSONS_PER_PASS = 500;
const MAX_WHY_CHARS = 200;
/** A lesson whose instruction is longer sits the check out: judged on a part, the rest is lost. */
const MAX_INSTRUCTION_CHARS = 600;
/** The sections that say what to do, as opposed to why (`why`) or on which case (`how`). */
const INSTRUCTION_SECTIONS = new Set<ExpertiseLessonSectionKey>([
  'rule',
  'good',
  'dont',
  'wrong',
  'correct',
]);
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

type DuplicateGroups = z.infer<typeof DeduplicationSchema>['groups'];

export interface ExpertiseUpkeepResult {
  /** Lessons folded into another one that already said the same. */
  merged: number;
  /** Lessons archived because practice stopped using them. */
  retired: number;
}

interface MergeCandidate {
  code: string;
  id: string;
  /** Where the lesson stops applying; `null` when nothing bounds it. */
  limits: string | null;
}

/**
 * What a lesson asks for beyond its title. Ingestion opens the `rule` section with the title and
 * may follow it with the subject the lesson applies to, so only the rest is worth reading again.
 */
const describeLesson = ({
  code,
  sections,
  title,
}: {
  code: string;
  sections: ExpertiseLessonSection[];
  title: string;
}) => {
  const body = (key: ExpertiseLessonSectionKey) =>
    sections.find((section) => section.key === key)?.body.trim() || null;
  const instruction = sections
    .filter(({ key }) => INSTRUCTION_SECTIONS.has(key))
    .map((section) => section.body.trim())
    .join('\n');
  const rule = instruction.startsWith(title) ? instruction.slice(title.length).trim() : instruction;
  return {
    code,
    limits: body('limits'),
    rule: rule || null,
    title,
    why: body('why')?.slice(0, MAX_WHY_CHARS) ?? null,
  };
};

/** One key for two codes, whichever of them a reading chose to keep. */
const pairKey = (a: string, b: string) => [a.trim(), b.trim()].sort().join(' ');

/** Every two lessons a reading weighed against each other and found to say the same. */
const repeatPairs = (groups: DuplicateGroups) =>
  new Set(
    groups.flatMap(({ duplicates, keep }) => {
      const repeats = duplicates.filter(({ nothingLost }) => nothingLost);
      return repeats.length < MAX_GROUP_SIZE ? repeats.map(({ code }) => pairKey(keep, code)) : [];
    }),
  );

/**
 * Turns the model's groups into merges that are safe to run: only listed codes, each used once,
 * and never folding away a lesson the user wrote, edited, restored or enforces. Such a lesson
 * stays beside `keep` instead of taking its place: the model checked that `keep` covers the
 * others, not that this one does, and it may be the narrower of the two.
 *
 * Two lessons that stop in different places are never folded either, whatever the model says: it
 * does call them repeats, and only one of the two limits would stay in force.
 *
 * `secondReading` is the same question asked again. About one reading in three sweeps in lessons
 * that only share a theme, a different set each time, so a pair is folded only when both name it.
 */
export const planMerges = (
  groups: DuplicateGroups,
  secondReading: DuplicateGroups,
  lessons: MergeCandidate[],
  protectedIds: Set<string>,
): { fromId: string; intoId: string }[] => {
  const byCode = new Map(lessons.map((lesson) => [lesson.code, lesson.id]));
  const limitsOf = new Map(lessons.map((lesson) => [lesson.id, lesson.limits]));
  const codeOf = new Map(lessons.map((lesson) => [lesson.id, lesson.code]));
  const confirmed = repeatPairs(secondReading);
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
    const [intoId, ...repeatIds] = members;
    return repeatIds
      .filter(
        (id) =>
          !protectedIds.has(id) &&
          limitsOf.get(id) === limitsOf.get(intoId) &&
          confirmed.has(pairKey(codeOf.get(id)!, codeOf.get(intoId)!)),
      )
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
    if (!domain) return 0;
    const lessons = active
      .map((lesson) => ({ ...lesson, described: describeLesson(lesson) }))
      .filter(
        ({ described: { limits, rule } }) =>
          (rule?.length ?? 0) + (limits?.length ?? 0) <= MAX_INSTRUCTION_CHARS,
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, MAX_LESSONS_PER_PASS);
    if (lessons.length < 2) return 0;

    // Without Redis there is no record of the last check, and an unbounded one would bill the
    // user for the same list every night.
    const checkedAt = await redisService.agentSignal.getLessonMergePass(domainId);
    if (checkedAt === undefined) return 0;
    const startedAt = new Date();
    if (
      checkedAt &&
      (startedAt.getTime() - checkedAt.getTime() < MERGE_PASS_INTERVAL_MS ||
        lessons[0].createdAt <= checkedAt)
    )
      return 0;

    const ai = new AiGenerationService(this.db, this.userId, this.workspaceId);
    const request = {
      ...chainExpertiseDeduplication({
        domainTitle: domain.title,
        lessons: lessons.map(({ described }) => described),
      }),
      ...(await resolveExpertiseModelConfig(this.db, this.userId)),
      schema: EXPERTISE_DEDUPLICATION_JSON_SCHEMA,
    };
    const readGroups = async () =>
      DeduplicationSchema.parse(
        await ai.generateObject(request, {
          metadata: { trigger: RequestTrigger.Expertise },
          tracing: {
            promptVersion: EXPERTISE_DEDUPLICATION_PROMPT_VERSION,
            scenario: TRACING_SCENARIOS.ExpertiseDeduplication,
            schemaName: EXPERTISE_DEDUPLICATION_JSON_SCHEMA.name,
          },
        }),
      ).groups;
    const groups = await readGroups();
    // Nothing found leaves nothing to confirm, so the second reading is not paid for.
    const secondReading = repeatPairs(groups).size > 0 ? await readGroups() : [];
    const merges = planMerges(
      groups,
      secondReading,
      lessons.map(({ code, described, id }) => ({ code, id, limits: described.limits })),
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
