import type { GoalCriterionDraft } from '@lobechat/builtin-tool-task';

import type { VerifyCriterionDraft } from '@/services/verify';
import { verifyService } from '@/services/verify';

interface GenerateGoalCriteriaParams {
  context?: string;
  goal: string;
}

export interface GeneratedGoalPlan {
  criteria: GoalCriterionDraft[];
  instruction: string;
  title: string;
}

/**
 * `reason` on the official provider's 403 for a personal user who has not
 * finished onboarding. It is the only usage-block reason sent to the client,
 * because the user can clear it alone.
 */
const NOT_ONBOARDED_BLOCK_REASON = 'not_onboarded';

/**
 * Whether a goal draft failed because the official provider blocks a user who
 * has not finished onboarding. The server keeps the runtime payload as the
 * tRPC `errorData`, so the block reason sits in its `_responseBody`.
 */
export const isNotOnboardedError = (error: unknown): boolean => {
  const errorData = (
    error as { data?: { errorData?: { _responseBody?: { reason?: unknown } } } } | null | undefined
  )?.data?.errorData;

  return errorData?._responseBody?.reason === NOT_ONBOARDED_BLOCK_REASON;
};

export const withGoalCriterionDefaults = (draft: VerifyCriterionDraft): GoalCriterionDraft => ({
  ...draft,
  onFail: draft.onFail ?? 'auto_repair',
  required: draft.required ?? true,
  verifierType: draft.verifierType ?? 'agent',
});

export const createFallbackGoalCriterion = (goal: string): GoalCriterionDraft => ({
  onFail: 'auto_repair',
  required: true,
  title: goal,
  verifierType: 'agent',
});

export const generateGoalCriteria = async ({
  context,
  goal,
}: GenerateGoalCriteriaParams): Promise<GeneratedGoalPlan> => {
  const generated = await verifyService.generateGoalPlan({
    context,
    goal,
    maxCriteria: 8,
  });

  if (!generated || generated.criteria.length === 0) throw new Error('No goal plan was generated.');

  return {
    ...generated,
    criteria: generated.criteria.map(withGoalCriterionDefaults),
    instruction: generated.instruction.trim() || goal.trim(),
  };
};
