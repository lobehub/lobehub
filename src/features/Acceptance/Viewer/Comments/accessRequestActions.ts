import type { AcceptanceAccessDecision, AcceptanceAccessRequestStatus } from '@lobechat/types';

/**
 * The answers a viewer is offered on one access request. Deciders answer
 * other people's requests; on their own, another decider has to grant it, so
 * they may only drop it — decline while pending, revoke once granted.
 */
export const accessRequestActions = ({
  canManage,
  own,
  status,
}: {
  canManage: boolean;
  own: boolean;
  status: AcceptanceAccessRequestStatus;
}): readonly AcceptanceAccessDecision[] => {
  if (!canManage) return [];
  if (status === 'pending') return own ? ['decline'] : ['decline', 'grant'];
  if (status === 'granted') return ['revoke'];
  return [];
};
