import { readHeterogeneousInterventionDeadline, type ToolIntervention } from '@lobechat/types';
import { useMemo } from 'react';

import { useDeadlineClock } from '@/hooks/useDeadlineClock';

import { type PendingIntervention } from '../store/slices/data/pendingInterventions';

export { useDeadlineClock };

export const isUnexpiredAt = (now: number) => (item: Pick<PendingIntervention, 'deadline'>) =>
  item.deadline === undefined || item.deadline > now;

/** The pending list with every card dropped the instant its producer stops waiting. */
export const useUnexpiredInterventions = (
  interventions: PendingIntervention[],
): PendingIntervention[] => {
  const now = useDeadlineClock(interventions.map((item) => item.deadline));
  return useMemo(() => interventions.filter(isUnexpiredAt(now)), [interventions, now]);
};

/**
 * Whether a tool row should read "timed out before it was answered" — live.
 *
 * Once `useUnexpiredInterventions` takes the card off screen at the deadline,
 * the inline row is the only place left to say what happened, and it has the
 * same problem the card list had: it only re-evaluates when something renders
 * it. A card whose answer is already in flight (`resolving`) was answered and
 * is never labelled as timed out.
 */
export const useIsTimedOutUnanswered = (
  intervention: ToolIntervention | undefined,
  state: unknown,
): boolean => {
  const deadline =
    intervention?.status === 'pending' && !intervention.resolving
      ? readHeterogeneousInterventionDeadline(state)
      : undefined;
  const now = useDeadlineClock([deadline]);
  return deadline !== undefined && now >= deadline;
};
