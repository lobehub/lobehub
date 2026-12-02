import { and, asc, eq, isNull, lt, or, sql } from 'drizzle-orm';

import type { NewProjectMember, NewProjectSite, ProjectMemberItem } from '../schemas';
import { projectMembers, projects, projectSites, workspaceMembers } from '../schemas';
import type { LobeChatDatabase } from '../type';
import { WorkspaceMemberModel } from './workspaceMember';

export type CreateProjectSiteInput = Pick<
  NewProjectSite,
  'acceptanceId' | 'createdByUserId' | 'name' | 'origins' | 'projectId' | 'workspaceId'
>;

export class ProjectSiteModel {
  constructor(private db: LobeChatDatabase) {}

  async create(input: CreateProjectSiteInput) {
    const [site] = await this.db.insert(projectSites).values(input).returning();
    return site;
  }

  async findById(id: string) {
    const [site] = await this.db
      .select()
      .from(projectSites)
      .where(eq(projectSites.id, id))
      .limit(1);
    return site ?? null;
  }

  async markSeen(id: string) {
    const sites = await this.db
      .update(projectSites)
      .set({ lastSeenAt: new Date() })
      .where(
        and(
          eq(projectSites.id, id),
          or(
            isNull(projectSites.lastSeenAt),
            lt(projectSites.lastSeenAt, sql`now() - interval '1 hour'`),
          ),
        ),
      )
      .returning({ id: projectSites.id });
    return sites.length > 0;
  }

  listByProject(projectId: string) {
    return this.db
      .select()
      .from(projectSites)
      .where(eq(projectSites.projectId, projectId))
      .orderBy(asc(projectSites.createdAt));
  }

  async update(
    projectId: string,
    id: string,
    value: Partial<Pick<NewProjectSite, 'acceptanceId' | 'name' | 'origins'>>,
  ) {
    const [site] = await this.db
      .update(projectSites)
      .set({ ...value, updatedAt: new Date() })
      .where(and(eq(projectSites.projectId, projectId), eq(projectSites.id, id)))
      .returning();
    return site ?? null;
  }

  async delete(projectId: string, id: string) {
    const [site] = await this.db
      .delete(projectSites)
      .where(and(eq(projectSites.projectId, projectId), eq(projectSites.id, id)))
      .returning();
    return site ?? null;
  }
}

export class ProjectMemberModel {
  constructor(private db: LobeChatDatabase) {}

  async add(input: Pick<NewProjectMember, 'addedByUserId' | 'projectId' | 'role' | 'userId'>) {
    return this.db.transaction(async (tx) => {
      const [project] = await tx
        .select({ workspaceId: projects.workspaceId })
        .from(projects)
        .where(eq(projects.id, input.projectId))
        .limit(1);
      if (!project?.workspaceId) return null;
      const member = await new WorkspaceMemberModel(tx, input.userId).getMemberForUpdate(
        project.workspaceId,
        input.userId,
      );
      if (!member) return null;
      const [added] = await tx
        .insert(projectMembers)
        .values({ ...input, workspaceId: project.workspaceId })
        .onConflictDoUpdate({
          target: [projectMembers.projectId, projectMembers.userId],
          set: { role: input.role, updatedAt: new Date() },
        })
        .returning();
      return added;
    });
  }

  async listByProject(projectId: string) {
    const rows = await this.db
      .select({ member: projectMembers })
      .from(projectMembers)
      .innerJoin(
        workspaceMembers,
        and(
          eq(workspaceMembers.workspaceId, projectMembers.workspaceId),
          eq(workspaceMembers.userId, projectMembers.userId),
        ),
      )
      .where(and(eq(projectMembers.projectId, projectId), isNull(workspaceMembers.deletedAt)))
      .orderBy(asc(projectMembers.createdAt));
    return rows.map(({ member }) => member);
  }

  /**
   * Every role override of the project, flagging the people who no longer hold
   * an active membership of its workspace. Leaving a workspace normally deletes
   * these rows; the flag lets an admin clear any that remain. A flagged row
   * grants nothing: `findActive` still requires an active membership.
   */
  async listWithDepartures(projectId: string) {
    const rows = await this.db
      .select({ activeMemberId: workspaceMembers.userId, member: projectMembers })
      .from(projectMembers)
      .leftJoin(
        workspaceMembers,
        and(
          eq(workspaceMembers.workspaceId, projectMembers.workspaceId),
          eq(workspaceMembers.userId, projectMembers.userId),
          isNull(workspaceMembers.deletedAt),
        ),
      )
      .where(eq(projectMembers.projectId, projectId))
      .orderBy(asc(projectMembers.createdAt));
    return rows.map(({ activeMemberId, member }) => ({ ...member, left: !activeMemberId }));
  }

  /**
   * Hands a workspace project to another active member of its workspace. The
   * target's membership row is locked so a concurrent removal cannot leave the
   * project owned by someone who just left. Returns `null` when the project is
   * not in that workspace or the target cannot own it: not an active member, or
   * a viewer, who could neither edit the project nor hand it back (the same rule
   * as member-to-member resource transfers).
   */
  async transferOwner(workspaceId: string, projectId: string, userId: string) {
    return this.db.transaction(async (tx) => {
      const member = await new WorkspaceMemberModel(tx, userId).getMemberForUpdate(
        workspaceId,
        userId,
      );
      if (!member || member.role === 'viewer') return null;
      const [project] = await tx
        .update(projects)
        .set({ updatedAt: new Date(), userId })
        .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
        .returning({ id: projects.id, userId: projects.userId });
      return project ?? null;
    });
  }

  async findById(id: string) {
    const [member] = await this.db
      .select()
      .from(projectMembers)
      .where(eq(projectMembers.id, id))
      .limit(1);
    return member ?? null;
  }

  async findActive(projectId: string, userId: string): Promise<ProjectMemberItem | null> {
    const [row] = await this.db
      .select({ member: projectMembers })
      .from(projectMembers)
      .innerJoin(
        workspaceMembers,
        and(
          eq(workspaceMembers.workspaceId, projectMembers.workspaceId),
          eq(workspaceMembers.userId, projectMembers.userId),
        ),
      )
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.userId, userId),
          isNull(workspaceMembers.deletedAt),
        ),
      )
      .limit(1);
    return row?.member ?? null;
  }

  async clearRole(workspaceId: string, projectId: string, userId: string) {
    const [member] = await this.db
      .delete(projectMembers)
      .where(
        and(
          eq(projectMembers.workspaceId, workspaceId),
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.userId, userId),
        ),
      )
      .returning();
    return member ?? null;
  }
}
