import { ProjectModel } from '../../models/project';
import { WorkspaceMemberModel } from '../../models/workspaceMember';
import type { LobeChatDatabase } from '../../type';

/**
 * Hands a workspace project to another member. The recipient's membership row
 * is locked in the same transaction as the ownership write, so a concurrent
 * removal cannot leave the project owned by someone who just left.
 */
export class ProjectOwnershipRepository {
  constructor(
    private readonly db: LobeChatDatabase,
    /** Who performs the transfer; the project must be readable to them. */
    private readonly actorId: string,
    private readonly workspaceId: string,
  ) {}

  /**
   * Returns `null` when the project is not a readable project of this workspace
   * or the recipient cannot own it: not an active member, or a viewer, who could
   * neither edit the project nor hand it back (the same rule as member-to-member
   * resource transfers).
   */
  async transfer(projectId: string, userId: string) {
    return this.db.transaction(async (tx) => {
      const member = await new WorkspaceMemberModel(tx, userId).getMemberForUpdate(
        this.workspaceId,
        userId,
      );
      if (!member || member.role === 'viewer') return null;
      return new ProjectModel(tx, this.actorId, this.workspaceId).transferOwner(projectId, userId);
    });
  }
}
