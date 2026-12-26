import type { LobeChatDatabase } from '@lobechat/database';
import type { ExpertisePromptDomain, ExpertisePromptLesson } from '@lobechat/prompts';
import { promptExpertise } from '@lobechat/prompts';
import { RequestTrigger } from '@lobechat/types';
import pMap from 'p-map';

import { ExpertiseModel } from '@/database/models/expertise';
import { UserModel } from '@/database/models/user';

import type { AgentShareGate } from '../../shareGate/types';

/**
 * The most the `<expertise>` block may take of a hetero run's payload, in UTF-8 bytes.
 *
 * A cloud sandbox run receives its whole payload base64-encoded inside one shell command, and
 * Linux caps a single argument at 128 KiB (`MAX_ARG_STRLEN`): base64 grows it by a third, so the
 * whole payload has about 96 KiB to share. Measured on the mounted lesson bases (2026-12-14), an
 * agent's lessons take 3.7 KB at p50, 54 KB at p95 and 235 KB at most, so the largest bases have
 * to be cut; 48 KiB keeps nearly all of them whole and leaves half the room to the rest of the
 * turn.
 */
export const HETERO_EXPERTISE_MAX_BYTES = 48 * 1024;

/** How many domains' lessons are read at once: an agent may have any number mounted. */
const LESSON_READ_CONCURRENCY = 5;

const byteLength = (text: string) => Buffer.byteLength(text, 'utf8');

type BudgetLesson = ExpertisePromptLesson & { hitCount?: number };
type BudgetDomain = Omit<ExpertisePromptDomain, 'lessons'> & { lessons: BudgetLesson[] };

const CLOSING_TAG = '\n</expertise>';

/**
 * Renders the `<expertise>` block within `maxBytes`. When every lesson does not fit, the
 * least-applied lessons are left out first (a domain's own order breaks ties). The block then
 * says how many were left out, so the agent knows the list is partial. Returns undefined when
 * not even the domains without lessons fit.
 */
export const renderExpertiseWithinBudget = (
  domains: BudgetDomain[],
  maxBytes: number = HETERO_EXPERTISE_MAX_BYTES,
): { content: string; omitted: number } | undefined => {
  if (domains.length === 0) return;

  const full = promptExpertise(domains);
  if (byteLength(full) <= maxBytes) return { content: full, omitted: 0 };

  const ranked = domains
    .flatMap((domain, domainIndex) =>
      domain.lessons.map((lesson, lessonIndex) => ({
        domainIndex,
        hits: lesson.hitCount ?? 0,
        lessonIndex,
      })),
    )
    .sort(
      (a, b) => b.hits - a.hits || a.domainIndex - b.domainIndex || a.lessonIndex - b.lessonIndex,
    );

  // Keeps the `kept` highest-ranked lessons, each in its domain's own order.
  const render = (kept: number) => {
    const keep = new Set(
      ranked.slice(0, kept).map(({ domainIndex, lessonIndex }) => `${domainIndex}:${lessonIndex}`),
    );
    const content = promptExpertise(
      domains.map((domain, domainIndex) => ({
        ...domain,
        lessons: domain.lessons.filter((_, lessonIndex) =>
          keep.has(`${domainIndex}:${lessonIndex}`),
        ),
      })),
    );
    const omitted = ranked.length - kept;
    const note = `\n\n${omitted} less-applied lessons are left out to keep this context short.`;
    // `promptExpertise` always ends with the closing tag; the note goes inside it.
    return { content: `${content.slice(0, -CLOSING_TAG.length)}${note}${CLOSING_TAG}`, omitted };
  };

  // The largest number of lessons that still fits: the size only grows with each lesson kept.
  let low = 0;
  let high = ranked.length - 1;
  let best: ReturnType<typeof render> | undefined;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const attempt = render(mid);
    if (byteLength(attempt.content) <= maxBytes) {
      best = attempt;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
};

export interface HeteroExpertiseContextDeps {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

/**
 * The agent's learned expertise (Labs → Self-evolving) for an external agent's
 * turn: the same `<expertise>` block an in-app run receives from
 * `ExpertiseContextInjector`, cut to {@link HETERO_EXPERTISE_MAX_BYTES}.
 *
 * An in-app run decides this in `resolveRunSettings` and `operationPrep`, both
 * of which a hetero run never reaches (it is dispatched before them), so the
 * same gates are repeated here:
 * - the run user turned Self-evolving on in Labs;
 * - not an eval attempt, which sees only what its case declares;
 * - a share visitor reads the creator's learned expertise only when the share
 *   allows reading memory.
 *
 * Best-effort: a failed read leaves the turn without the block rather than
 * failing the dispatch.
 */
export const buildHeteroExpertiseContext = async (
  deps: HeteroExpertiseContextDeps,
  params: {
    agentId: string;
    shareGate?: Pick<AgentShareGate, 'shareConfig'>;
    trigger?: string;
  },
): Promise<string | undefined> => {
  const { agentId, shareGate, trigger } = params;
  if (trigger === RequestTrigger.Eval) return;
  if (shareGate && !shareGate.shareConfig.allowReadMemory) return;

  try {
    const preference = await new UserModel(deps.db, deps.userId).getUserPreference();
    if (preference?.lab?.enableSelfLearning !== true) return;

    const expertiseModel = new ExpertiseModel(deps.db, deps.userId, deps.workspaceId);
    const bindings = await expertiseModel.listDomainsForAgent(agentId);
    if (bindings.length === 0) return;

    const domains = await pMap(
      bindings,
      async ({ domain }) => ({
        ...domain,
        lessons: await expertiseModel.listLessons(domain.id),
      }),
      { concurrency: LESSON_READ_CONCURRENCY },
    );
    const rendered = renderExpertiseWithinBudget(domains);
    if (!rendered) {
      console.warn('Hetero expertise context does not fit even without lessons:', agentId);
      return;
    }
    if (rendered.omitted > 0) {
      console.warn(
        'Hetero expertise context cut to fit: agent=%s omitted=%d bytes=%d',
        agentId,
        rendered.omitted,
        byteLength(rendered.content),
      );
    }
    return rendered.content;
  } catch (error) {
    console.error('Failed to build expertise context for hetero agent:', agentId, error);
    return;
  }
};
