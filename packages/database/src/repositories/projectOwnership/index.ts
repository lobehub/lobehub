import { and, eq } from 'drizzle-orm';

import { ProjectModel } from '../../models/project';
import { WorkspaceMemberModel } from '../../models/workspaceMember';
import {
  agents,
  environments,
  knowledgeBases,
  projectAgents,
  projectKnowledgeBases,
  projects,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';

export type ProjectOwnershipTransferResult =
  | { project: { id: string; userId: string }; status: 'transferred' }
  /** The project is not a readable project of this workspace. */
  | { status: 'notFound' }
  /** The project, its main agent, an agent or a knowledge base is private to someone. */
  | { status: 'privateBindings' }
  /** Not an active member, or a viewer who could neither edit the project nor hand it back. */
  | { status: 'recipientCannotOwn' };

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

  async transfer(projectId: string, userId: string): Promise<ProjectOwnershipTransferResult> {
    return this.db.transaction(async (tx) => {
      const member = await new WorkspaceMemberModel(tx, userId).getMemberForUpdate(
        this.workspaceId,
        userId,
      );
      // Same rule as member-to-member resource transfers.
      if (!member || member.role === 'viewer') return { status: 'recipientCannotOwn' };
      // Lock the project so it cannot turn private between this check and the write.
      const [locked] = await tx
        .select({ visibility: projects.visibility })
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.workspaceId, this.workspaceId)))
        .for('update');
      if (!locked) return { status: 'notFound' };
      if (locked.visibility === 'private' || (await this.hasPrivateBindings(tx, projectId)))
        return { status: 'privateBindings' };
      const project = await new ProjectModel(tx, this.actorId, this.workspaceId).transferOwner(
        projectId,
        userId,
      );
      if (!project) return { status: 'notFound' };
      // The project's own environment belongs to its creator: once the project is
      // deleted, a built environment outlives it as a standalone row that only its
      // owner can manage, so it has to follow the project to the new owner.
      await tx
        .update(environments)
        .set({ updatedAt: new Date(), userId })
        .where(eq(environments.projectId, projectId));
      return { project, status: 'transferred' };
    });
  }

  /**
   * Only `projects.user_id` moves, so anything the project relies on that is
   * private to someone would leave the new owner with a project missing pieces.
   * Making a project public does not re-check what it already binds.
   */
  private async hasPrivateBindings(tx: LobeChatDatabase, projectId: string) {
    const [coordinator] = await tx
      .select({ id: agents.id })
      .from(projects)
      .innerJoin(agents, eq(agents.id, projects.coordinatorAgentId))
      .where(and(eq(projects.id, projectId), eq(agents.visibility, 'private')))
      .limit(1);
    if (coordinator) return true;
    const [agent] = await tx
      .select({ id: agents.id })
      .from(projectAgents)
      .innerJoin(agents, eq(agents.id, projectAgents.agentId))
      .where(and(eq(projectAgents.projectId, projectId), eq(agents.visibility, 'private')))
      .limit(1);
    if (agent) return true;
    const [knowledgeBase] = await tx
      .select({ id: knowledgeBases.id })
      .from(projectKnowledgeBases)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, projectKnowledgeBases.knowledgeBaseId))
      .where(
        and(
          eq(projectKnowledgeBases.projectId, projectId),
          eq(knowledgeBases.visibility, 'private'),
        ),
      )
      .limit(1);
    return !!knowledgeBase;
  }
}
