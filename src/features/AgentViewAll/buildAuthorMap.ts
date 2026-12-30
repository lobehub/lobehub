import { getWorkspaceMemberNickname } from '@/utils/workspaceMemberName';

import type { AgentRowAuthor } from './AgentRow';

/** Structural subset of a membership row, satisfied by both the OSS and Cloud member types. */
export type AuthorMember = Parameters<typeof getWorkspaceMemberNickname>[0] & {
  deletedAt?: Date | string | null;
  user?: {
    avatar?: string | null;
    email?: string | null;
    fullName?: string | null;
    username?: string | null;
  } | null;
  userId: string;
};

export interface AgentAuthor extends AgentRowAuthor {
  /** Set only for a member who left: their plain name, without the "(left)" label. */
  leftName?: string;
}

const displayName = (member: AuthorMember) =>
  getWorkspaceMemberNickname(member) ||
  member.user?.fullName ||
  member.user?.username ||
  member.user?.email ||
  undefined;

/**
 * `userId → author` for the Agent list. Current members come first; members who
 * have since left (soft-deleted rows) fill the remaining ids with their old
 * name and avatar, labelled through `formatLeft`, so their Agents keep a real
 * author instead of falling into "Unknown author". A member who rejoined stays
 * a current member.
 */
export const buildAuthorMap = (
  members: AuthorMember[],
  allMembers: AuthorMember[],
  formatLeft: (name: string) => string,
): Map<string, AgentAuthor> => {
  const map = new Map<string, AgentAuthor>();
  for (const member of members) {
    if (!member.user) continue;
    map.set(member.userId, { avatar: member.user.avatar, name: displayName(member) });
  }
  for (const member of allMembers) {
    if (!member.deletedAt || !member.user || map.has(member.userId)) continue;
    const name = displayName(member);
    if (!name) continue;
    map.set(member.userId, {
      avatar: member.user.avatar,
      leftName: name,
      name: formatLeft(name),
    });
  }
  return map;
};
