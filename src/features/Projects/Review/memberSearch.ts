export interface MemberCandidate {
  avatar?: string | null;
  email?: string | null;
  name: string;
  userId: string;
}

/** Matches a workspace member by display name or email, ignoring case. */
export const filterMemberCandidates = <T extends MemberCandidate>(
  candidates: T[],
  query: string,
): T[] => {
  const keyword = query.trim().toLocaleLowerCase();
  if (!keyword) return candidates;
  return candidates.filter((member) =>
    [member.name, member.email].some((field) => field?.toLocaleLowerCase().includes(keyword)),
  );
};

/**
 * Every role change is authorized as the acting admin, and a project role overrides the
 * workspace one. Saving the actor's own change first could demote them mid-batch and get the
 * rest refused, so it goes last.
 */
export const actorLast = (userIds: string[], actorId?: string): string[] =>
  actorId && userIds.includes(actorId)
    ? [...userIds.filter((id) => id !== actorId), actorId]
    : userIds;

type WorkspaceCandidate = MemberCandidate & { role?: string | null };

interface MemberListLike {
  availableMembers?: WorkspaceCandidate[];
  members?: { left?: boolean; user: WorkspaceCandidate | null }[];
}

/**
 * Who a project can be handed to: every active workspace member, with or without a project role,
 * except whoever already owns it. People who have left are never offered, and neither are
 * workspace viewers, who could not edit the project or hand it back; the server refuses both.
 */
export const transferCandidates = (data: MemberListLike, ownerId: string): MemberCandidate[] =>
  [
    ...(data.availableMembers ?? []),
    ...(data.members ?? []).flatMap((member) => (member.user && !member.left ? [member.user] : [])),
  ]
    .filter((member) => member.userId !== ownerId && member.role !== 'viewer')
    .sort((a, b) => a.name.localeCompare(b.name));
