import type { AgentShareVisitorContext } from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';

import type { AgentRunSlotOwner } from './runSlots';

/** The fee and slot follow the same principal. A personal visitor's null is intentional. */
export const visitorRunOwnerOf = (
  visitor?: Pick<AgentShareVisitorContext, 'visitorScope' | 'visitorUserId'>,
): AgentRunSlotOwner | undefined =>
  visitor?.visitorScope
    ? { userId: visitor.visitorUserId, workspaceId: visitor.visitorScope.workspaceId }
    : undefined;

/** A timeout can outlive the step snapshot. This marker grants no access to the conversation. */
export const readVisitorRunOwner = (metadata?: Record<string, unknown> | null) => {
  const owner = metadata?.visitorRunOwner;
  if (!isRecord(owner) || typeof owner.userId !== 'string') return;
  if (owner.workspaceId !== null && typeof owner.workspaceId !== 'string') return;
  return { userId: owner.userId, workspaceId: owner.workspaceId };
};
