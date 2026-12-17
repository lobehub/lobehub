import { buildUserSkillIdentifier } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';
import type {
  GoalRolloutLearning,
  GoalRolloutPlanSkill,
  SkillVersionOrigin,
} from '@lobechat/types';
import { nanoid } from '@lobechat/utils';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { AgentSkillModel } from '@/database/models/agentSkill';
import { type ExpertiseCarrier, ExpertiseModel } from '@/database/models/expertise';
import { expertiseBindings, expertiseDomains } from '@/database/schemas';

import { UserSkillService } from '../userSkill';

/**
 * A batch's execution plan lives as a skill in the skill library
 * (`agent_skills`), not as text copied into every unit: units load the skill,
 * each Template revision is one of its versions, and the skill outlives the
 * goal for reuse elsewhere. It is a library skill rather than one agent's own,
 * because the goal's executor can change while the batch runs.
 *
 * A batch planned before that keeps its skill in the documents-backed user
 * skill library (`user-skills:<name>`, no `identifier` on the reference); its
 * revisions still go there, so a running batch never switches store mid-way.
 *
 * A gate break also teaches the batch. Its guidance becomes a rule in the
 * batch's expertise domain, and every later unit's acceptance adds it as a
 * clause it must meet (see `learnedRulesClause`) on top of the unit's own
 * contract — so a break revises the plan, the executor and the verifier
 * together.
 */

const MAX_TITLE = 80;
const MAX_DESCRIPTION = 240;

const oneLine = (text: string, max: number) => {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** Longest a plan skill name runs before it is cut at a word. */
const MAX_NAME = 48;

/** Lowercase ASCII words of `text` as a slug, cut at a word within `MAX_NAME`. */
const slugWords = (text: string) => {
  let slug = '';
  for (const word of text
    .normalize('NFKD')
    .toLowerCase()
    .split(/[^\da-z]+/)) {
    if (!word) continue;
    const next = slug ? `${slug}-${word}` : word;
    if (next.length > MAX_NAME) break;
    slug = next;
  }
  return slug;
};

/** A slug carries meaning when it holds a word, not only a version or an id. */
const isReadable = (slug: string) => /[a-z]{3}/.test(slug);

/**
 * The batch's skill name, read in the user's library and in every unit's brief,
 * so it says what the plan does: the name the planner gave it, else the ASCII
 * words of the goal title, and only when neither reads as words the batch id.
 * The library keeps names unique, suffixing a clash.
 */
export const planSkillName = (params: {
  batchNodeId: string;
  goalTitle?: string;
  name?: string;
}) => {
  const named = slugWords(params.name ?? '');
  if (isReadable(named)) return named;
  const fromTitle = slugWords(params.goalTitle ?? '');
  if (isReadable(fromTitle)) return `${fromTitle}-plan`;
  return `goal-plan-${params.batchNodeId
    .toLowerCase()
    .replaceAll(/[^\da-z]+/g, '')
    .slice(0, 8)}`;
};

/** The identifier a unit's Task names to load the plan skill. */
export const planSkillIdentifier = (skill: GoalRolloutPlanSkill) =>
  skill.identifier ?? buildUserSkillIdentifier(skill.name);

/** How many names a plan skill tries before giving up on a library full of clashes. */
const MAX_NAME_ATTEMPTS = 50;

/** Every version of a plan skill is written by the goal system, not a person or a run. */
const PLAN_ORIGIN: SkillVersionOrigin = { kind: 'system' };

const isUniqueViolation = (error: unknown) => {
  const code =
    (error as { code?: string })?.code ?? (error as { cause?: { code?: string } })?.cause?.code;
  return code === '23505';
};

/** Opens the instruction a plan-skill brief writes under its `Unit:` line. */
export const PLAN_SKILL_BRIEF_LEAD = "Do this unit by the batch's execution plan";

/**
 * A unit's brief. With a plan skill the brief names the skill — the run loads
 * its latest version — and still carries the plan as it stood at dispatch, so a
 * run that could not load the skill (deleted, or a failed read) works from the
 * plan rather than from nothing.
 */
export const planUnitBrief = (
  title: string,
  plan: { outline?: string; skill?: GoalRolloutPlanSkill },
): string =>
  plan.skill
    ? [
        `Unit: ${title}`,
        `${PLAN_SKILL_BRIEF_LEAD}, the skill \`${planSkillIdentifier(plan.skill)}\` loaded for this run. Follow its latest version.`,
        plan.outline &&
          `If that skill is not loaded in this run, follow the plan as it stood at dispatch:\n\n${plan.outline}`,
      ]
        .filter(Boolean)
        .join('\n\n')
    : [plan.outline, `Unit: ${title}`].filter(Boolean).join('\n\n');

/**
 * The clause a batch unit's acceptance adds for what the batch learned: every
 * rule in full (the title is a truncated label), on top of the unit's own
 * contract.
 */
export const learnedRulesClause = (
  learnings: readonly Pick<GoalRolloutLearning, 'rule' | 'title'>[],
): string | undefined =>
  learnings.length
    ? `Rules this batch learned from its release gate (each must also hold):\n${learnings
        .map((learning) => `- ${(learning.rule ?? learning.title).trim()}`)
        .join('\n')}`
    : undefined;

/** The one expertise domain a carrier keeps for every goal batch it runs. */
export const BATCH_DOMAIN_TITLE = 'Goal batch rules';
/** Its gate question — with the title, how a generated batch domain is recognized. */
const BATCH_DOMAIN_FILTER = 'Doing or verifying a unit of a goal batch.';

export class BatchPlanSkillService {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  private library = () => new AgentSkillModel(this.db, this.userId, this.workspaceId);

  /**
   * Writes v1 of a batch's plan as a library skill. The library keeps names
   * unique, so a clash takes the next free `-2`, `-3`… suffix.
   */
  create = async (params: {
    batchNodeId: string;
    goalId: string;
    goalTitle: string;
    /** The planner's slug for the plan; see {@link planSkillName}. */
    name?: string;
    plan: string;
  }): Promise<GoalRolloutPlanSkill> => {
    const base = planSkillName(params);
    const description = oneLine(
      `How each unit of "${oneLine(params.goalTitle, MAX_TITLE)}" is done. Revised whenever the batch's release gate sends it back.`,
      MAX_DESCRIPTION,
    );
    const library = this.library();
    for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt++) {
      const name = attempt === 1 ? base : `${base}-${attempt}`;
      if (await library.findByName(name)) continue;
      try {
        // Its own savepoint: a name another member's private skill already
        // holds fails on the unique index, and the next name is tried.
        const skill = await this.db.transaction((tx) =>
          new AgentSkillModel(
            tx as unknown as LobeChatDatabase,
            this.userId,
            this.workspaceId,
          ).create(
            {
              content: params.plan,
              description,
              identifier: `user.${nanoid(12)}`,
              manifest: { description, name },
              name,
              resources: {},
              source: 'user',
              // A plan is the goal owner's: other members see it through the goal.
              visibility: 'private',
            },
            { note: 'Round 1 plan.', origin: PLAN_ORIGIN },
          ),
        );
        return { id: skill.id, identifier: skill.identifier, name: skill.name };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    throw new Error(`No free skill name for ${base}`);
  };

  /**
   * Moves a batch that predates plan skills into one: the plan's earlier
   * versions, oldest first, become the skill's versions, so version N still
   * reads as round N.
   */
  adopt = async (params: {
    batchNodeId: string;
    goalId: string;
    goalTitle: string;
    versions: string[];
  }): Promise<GoalRolloutPlanSkill | undefined> => {
    const [first, ...rest] = params.versions.filter((text) => text.trim());
    if (!first) return undefined;
    const skill = await this.create({ ...params, plan: first });
    for (const [index, plan] of rest.entries()) {
      await this.revise(skill, { goalId: params.goalId, plan, revision: index + 2 });
    }
    return skill;
  };

  /**
   * Writes the plan's next version; returns its number, or undefined when the
   * skill is gone. A plan that reads as before publishes no version and
   * returns the current one.
   */
  revise = async (
    skill: GoalRolloutPlanSkill,
    params: { goalId: string; guidance?: string; plan: string; revision: number },
  ): Promise<number | undefined> => {
    // A batch planned before plans moved into the skill library.
    if (!skill.identifier)
      return new UserSkillService(this.db, this.userId, this.workspaceId).reviseSkill(skill.id, {
        body: params.plan,
        note: params.guidance,
        origin: { goalId: params.goalId, revision: params.revision },
      });

    const library = this.library();
    if (!(await library.findById(skill.id))) return undefined;
    const row = await library.update(
      skill.id,
      { content: params.plan },
      {
        note: params.guidance?.trim() || `Round ${params.revision} plan.`,
        origin: PLAN_ORIGIN,
      },
    );
    return row?.latestVersion ?? undefined;
  };

  /**
   * Teaches the batch what a break found: a rule in its expertise domain
   * (opened on the first break). Nothing is compiled from it: later units'
   * acceptance carries the rule as a clause of its requirement.
   */
  /**
   * The batch domain bound to exactly this carrier, if it has one. Not the
   * carrier's resolved list: a project also sees the owner's domains, and a
   * rule meant for one carrier must not land in a group that belongs to another.
   */
  private findBatchDomain = async (carrier: ExpertiseCarrier) => {
    const binding =
      carrier.type === 'agent'
        ? eq(expertiseBindings.agentId, carrier.id)
        : carrier.type === 'project'
          ? eq(expertiseBindings.projectId, carrier.id)
          : and(
              this.workspaceId
                ? eq(expertiseBindings.boundWorkspaceId, this.workspaceId)
                : eq(expertiseBindings.boundUserId, this.userId),
              isNull(expertiseBindings.agentId),
              isNull(expertiseBindings.projectId),
            );
    const [row] = await this.db
      .select({ id: expertiseDomains.id })
      .from(expertiseBindings)
      .innerJoin(expertiseDomains, eq(expertiseDomains.id, expertiseBindings.domainId))
      .where(
        and(
          binding,
          eq(expertiseDomains.userId, this.userId),
          eq(expertiseDomains.title, BATCH_DOMAIN_TITLE),
          eq(expertiseDomains.domainFilter, BATCH_DOMAIN_FILTER),
        ),
      )
      .limit(1);
    return row?.id;
  };

  learn = async (params: {
    /** Where the domain is mounted: the executing agent, else the user. */
    carrier: ExpertiseCarrier;
    domainId?: string;
    /** What the gate found, in words. */
    found: string;
    goalTitle: string;
    guidance: string;
    planSkill?: GoalRolloutPlanSkill;
    revision: number;
  }): Promise<{ domainId: string; learning: GoalRolloutLearning } | undefined> => {
    const expertise = new ExpertiseModel(this.db, this.userId, this.workspaceId);
    // Two goals on the same carrier can break at once, each under only its own
    // goal lock: serialize finding-or-creating the carrier's domain, so the
    // second sees the first's instead of creating another. Held until the
    // enclosing transaction ends.
    const carrierKey =
      params.carrier.type === 'user'
        ? `user:${this.workspaceId ?? this.userId}`
        : `${params.carrier.type}:${params.carrier.id}`;
    await this.db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`goal-batch-domain:${carrierKey}`}))`,
    );
    // One domain per carrier for every batch it runs, not one per batch: each
    // run's expertise snapshot loads every domain its agent carries, so a
    // domain per batch would grow that load with every batch ever run.
    const domainId =
      params.domainId ??
      (await this.findBatchDomain(params.carrier)) ??
      (await expertise.createDomain({
        brief: 'What the release gates of goal batches have learned.',
        carrier: params.carrier,
        domainFilter: BATCH_DOMAIN_FILTER,
        title: BATCH_DOMAIN_TITLE,
      }));
    const scope = params.planSkill
      ? `the batch plan ${planSkillIdentifier(params.planSkill)}`
      : `the batch of "${params.goalTitle}"`;

    const title = oneLine(params.guidance, MAX_TITLE);
    const lesson = await expertise.createRule({
      compilability: 'compilable',
      domainId,
      enforcement: 'block',
      how: params.guidance,
      title,
      why: `The release gate of round ${params.revision} of ${scope} sent it back: ${params.found}`,
    });
    if (!lesson) return undefined;

    return {
      domainId,
      learning: {
        lessonCode: lesson.code,
        lessonId: lesson.id,
        revision: params.revision,
        rule: params.guidance,
        title,
      },
    };
  };
}
