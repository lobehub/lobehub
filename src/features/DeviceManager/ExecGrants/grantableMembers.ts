import type { useWorkspaceMembers } from '@/business/client/hooks/useWorkspaceMembers';

/** A member row as the workspace member list returns it (the cloud build enriches it). */
type WorkspaceMemberRow = ReturnType<typeof useWorkspaceMembers>[number];

/**
 * Members a manager can grant exec on a public workspace device. The enroller,
 * owners and admins already run commands on it without a grant, and viewers
 * cannot be granted, so none of them is offered; neither is a member who
 * already holds a grant.
 */
export const grantableMembers = (
  members: WorkspaceMemberRow[],
  { enrollerUserId, grantedUserIds }: { enrollerUserId?: string; grantedUserIds: Set<string> },
): WorkspaceMemberRow[] =>
  members.filter(
    (member) =>
      member.role === 'member' &&
      member.userId !== enrollerUserId &&
      !grantedUserIds.has(member.userId),
  );

/** Expiry choices, in hours; `null` keeps the grant until it is revoked. */
export const EXEC_GRANT_DURATIONS = [1, 24, 24 * 7, 24 * 30, null] as const;
export type ExecGrantDuration = (typeof EXEC_GRANT_DURATIONS)[number];

export const expiresAtFor = (hours: ExecGrantDuration, now = Date.now()): Date | undefined =>
  hours === null ? undefined : new Date(now + hours * 3_600_000);
