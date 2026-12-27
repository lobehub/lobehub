import type { AgentShareVisitorContext } from '@lobechat/types';

export interface VisitorFileOwner {
  userId: string;
  workspaceId?: string;
}

/** Private objects served by the authenticated application, not the public file proxy. */
export const VISITOR_EXPORT_PREFIX = 'visitor-exports/';

/** Only the files of a visitor-funded run use this identity. The topic stays creator-owned. */
export const visitorFileOwner = (
  visitor?: Pick<AgentShareVisitorContext, 'visitorScope' | 'visitorUserId'> | null,
): VisitorFileOwner | undefined =>
  visitor?.visitorScope
    ? { userId: visitor.visitorUserId, workspaceId: visitor.visitorScope.workspaceId ?? undefined }
    : undefined;
