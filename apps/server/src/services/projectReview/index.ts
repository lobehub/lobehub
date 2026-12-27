import {
  PROJECT_CREATOR_TRANSFER_FIRST,
  PROJECT_MEMBER_ROLES,
  PROJECT_PRIVATE_TRANSFER,
  type ProjectMemberRole,
} from '@lobechat/types';
import { normalizeSiteOrigin } from '@lobechat/utils/siteOrigin';
import { TRPCError } from '@trpc/server';
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm';

import { ProjectMemberModel, ProjectSiteModel } from '@/database/models/projectReview';
import { WorkspaceMemberModel } from '@/database/models/workspaceMember';
import { ProjectOwnershipRepository } from '@/database/repositories/projectOwnership';
import { acceptances, projectSites, users, verifyRuns, workspaceMembers } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import {
  findProjectReviewScope,
  type ProjectReviewScope,
  resolveProjectReviewRole,
} from '@/server/services/acceptanceReview/projectAccess';

const siteReviewTitle = (name: string) => `Site review · ${name}`;

/** The acceptance page opens the first exact origin; a wildcard has no address to open. */
const sitePreviewUrl = (origins: string[]) => origins.find((origin) => !origin.includes('://*.'));

export interface SiteInput {
  name: string;
  origins: string[];
}

export class ProjectReviewService {
  private sites: ProjectSiteModel;
  private members: ProjectMemberModel;

  constructor(
    private db: LobeChatDatabase,
    private userId: string,
  ) {
    this.sites = new ProjectSiteModel(db);
    this.members = new ProjectMemberModel(db);
  }

  async listSites(projectId: string) {
    await this.assertRole(projectId, PROJECT_MEMBER_ROLES);
    return this.sites.listByProject(projectId);
  }

  async createSite(projectId: string, input: SiteInput) {
    const project = await this.assertRole(projectId, ['member', 'admin']);
    const origins = this.normalizeOrigins(input.origins);
    const name = input.name.trim();
    const previewUrl = sitePreviewUrl(origins);

    return this.db.transaction(async (tx) => {
      const [site] = await tx
        .insert(projectSites)
        .values({
          createdByUserId: this.userId,
          name,
          origins,
          projectId,
          workspaceId: project.workspaceId,
        })
        .returning();
      const [acceptance] = await tx
        .insert(acceptances)
        .values({
          metadata: { title: siteReviewTitle(name) },
          projectId,
          status: 'delivered',
          subjectId: site.id,
          subjectType: 'site',
          userId: this.userId,
          visibility: 'private',
          workspaceId: project.workspaceId,
        })
        .returning();
      await tx.insert(verifyRuns).values({
        acceptanceId: acceptance.id,
        metadata: previewUrl ? { previewUrl } : {},
        roundIndex: 1,
        userId: this.userId,
        workspaceId: project.workspaceId,
      });
      const [linked] = await tx
        .update(projectSites)
        .set({ acceptanceId: acceptance.id })
        .where(eq(projectSites.id, site.id))
        .returning();
      return linked;
    });
  }

  async updateSite(siteId: string, input: Partial<SiteInput>) {
    const site = await this.findSite(siteId);
    await this.assertRole(site.projectId, ['member', 'admin']);
    const name = input.name?.trim();
    const origins = input.origins ? this.normalizeOrigins(input.origins) : undefined;

    return this.db.transaction(async (tx) => {
      const updated = await new ProjectSiteModel(tx).update(site.projectId, siteId, {
        name,
        origins,
      });
      if (!site.acceptanceId) return updated;

      if (name) {
        const [acceptance] = await tx
          .select({ metadata: acceptances.metadata })
          .from(acceptances)
          .where(eq(acceptances.id, site.acceptanceId));
        await tx
          .update(acceptances)
          .set({ metadata: { ...acceptance?.metadata, title: siteReviewTitle(name) } })
          .where(eq(acceptances.id, site.acceptanceId));
      }

      // Keep the standing review's preview on an origin the site still registers.
      if (origins) {
        const previewUrl = sitePreviewUrl(origins);
        const runs = await tx
          .select({ id: verifyRuns.id, metadata: verifyRuns.metadata })
          .from(verifyRuns)
          .where(eq(verifyRuns.acceptanceId, site.acceptanceId));
        for (const run of runs) {
          const { previewUrl: _previous, ...metadata } = run.metadata ?? {};
          await tx
            .update(verifyRuns)
            .set({ metadata: previewUrl ? { ...metadata, previewUrl } : metadata })
            .where(eq(verifyRuns.id, run.id));
        }
      }
      return updated;
    });
  }

  async deleteSite(siteId: string) {
    const site = await this.findSite(siteId);
    await this.assertRole(site.projectId, ['member', 'admin']);
    await this.db.transaction(async (tx) => {
      await tx
        .delete(projectSites)
        .where(and(eq(projectSites.projectId, site.projectId), eq(projectSites.id, siteId)));
      if (site.acceptanceId)
        await tx.delete(acceptances).where(eq(acceptances.id, site.acceptanceId));
    });
  }

  async listMembers(projectId: string) {
    const project = await this.assertRole(projectId, ['admin']);
    const rows = project.workspaceId ? await this.members.listWithDepartures(projectId) : [];
    const people = project.workspaceId
      ? await this.db
          .select({
            avatar: users.avatar,
            email: users.email,
            fullName: users.fullName,
            role: workspaceMembers.role,
            userId: users.id,
            username: users.username,
          })
          .from(workspaceMembers)
          .innerJoin(users, eq(users.id, workspaceMembers.userId))
          .where(
            and(
              eq(workspaceMembers.workspaceId, project.workspaceId),
              isNull(workspaceMembers.deletedAt),
            ),
          )
          .orderBy(asc(users.fullName), asc(users.username), asc(users.id))
      : [];
    const profiles = people.map(({ fullName, username, ...person }) => ({
      ...person,
      name: fullName || username || person.email || person.userId,
    }));
    const peopleById = new Map(profiles.map((person) => [person.userId, person]));
    const overridden = new Set(rows.map((row) => row.userId));
    // Someone who left keeps their account, so an admin can still tell who they are removing.
    const leftIds = rows.filter((row) => row.left).map((row) => row.userId);
    const departed = leftIds.length
      ? await this.db
          .select({
            email: users.email,
            fullName: users.fullName,
            userId: users.id,
            username: users.username,
          })
          .from(users)
          .where(inArray(users.id, leftIds))
      : [];
    const departedById = new Map(departed.map((person) => [person.userId, person]));
    return {
      availableMembers: profiles.filter((person) => !overridden.has(person.userId)),
      /** The creator has left the workspace; transfer the project before removing them. */
      creatorLeft: !!project.workspaceId && !peopleById.has(project.userId),
      members: rows.map(({ left, ...row }) => {
        const formerProfile = left ? departedById.get(row.userId) : undefined;
        return {
          ...row,
          formerProfile: formerProfile
            ? {
                email: formerProfile.email,
                name: formerProfile.fullName || formerProfile.username || formerProfile.email,
              }
            : null,
          left,
          user: peopleById.get(row.userId) ?? null,
        };
      }),
      workspaceId: project.workspaceId,
    };
  }

  /**
   * Hands the project to another active member of its workspace, directly: the
   * usual case is a creator who has left, so there is nobody to send a transfer
   * request. The previous creator keeps the project role they already had
   * (inherited or overridden) and only loses what is reserved for the creator,
   * such as changing visibility.
   */
  async transferProject(projectId: string, userId: string) {
    const project = await this.assertCanTransfer(projectId);
    if (project.userId === userId)
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'This member already owns the project' });
    const result = await new ProjectOwnershipRepository(
      this.db,
      this.userId,
      project.workspaceId,
    ).transfer(projectId, userId);
    switch (result.status) {
      case 'transferred': {
        return result.project;
      }
      case 'privateBindings': {
        throw new TRPCError({ code: 'BAD_REQUEST', message: PROJECT_PRIVATE_TRANSFER });
      }
      case 'recipientCannotOwn': {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Select an active workspace member who can edit',
        });
      }
      case 'notFound': {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Project not found' });
      }
    }
  }

  /**
   * Who the project can go to: active, non-viewer members other than its owner.
   * Readable by anyone allowed to transfer, which includes a creator without the
   * admin role who cannot load the member list.
   */
  async listTransferCandidates(projectId: string) {
    const project = await this.assertCanTransfer(projectId);
    const people = await this.db
      .select({
        avatar: users.avatar,
        email: users.email,
        fullName: users.fullName,
        userId: users.id,
        username: users.username,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(
        and(
          eq(workspaceMembers.workspaceId, project.workspaceId),
          isNull(workspaceMembers.deletedAt),
          ne(workspaceMembers.role, 'viewer'),
          ne(workspaceMembers.userId, project.userId),
        ),
      )
      .orderBy(asc(users.fullName), asc(users.username), asc(users.id));
    return people.map(({ fullName, username, ...person }) => ({
      ...person,
      name: fullName || username || person.email || person.userId,
    }));
  }

  /** Admins, or the active creator whatever their role, may hand over a public workspace project. */
  private async assertCanTransfer(projectId: string) {
    const project = await findProjectReviewScope(this.db, projectId);
    if (!project) throw new TRPCError({ code: 'NOT_FOUND', message: 'Project not found' });
    const role = await resolveProjectReviewRole(this.db, this.userId, project);
    if (role !== 'admin' && !(role && project.userId === this.userId))
      throw new TRPCError({ code: 'FORBIDDEN', message: 'Cannot transfer this project' });
    const { workspaceId } = project;
    if (!workspaceId)
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Only a workspace project can be transferred',
      });
    // A private project's main agent and libraries are private to its creator
    // too; moving only the project would leave the new owner a project with
    // those pieces missing. It has to be made public first, and the repository
    // refuses a public one that still binds anything private.
    if (project.visibility === 'private')
      throw new TRPCError({ code: 'BAD_REQUEST', message: PROJECT_PRIVATE_TRANSFER });
    return { ...project, workspaceId };
  }

  /**
   * Removes someone who has left the workspace from the project. Active members
   * follow their workspace role instead, and the creator stays until the
   * project is transferred, so neither can be removed here.
   */
  async removeMember(projectId: string, userId: string) {
    const project = await this.assertRole(projectId, ['admin']);
    if (!project.workspaceId)
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Project members require a workspace' });
    if (project.userId === userId)
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: PROJECT_CREATOR_TRANSFER_FIRST });
    const active = await new WorkspaceMemberModel(this.db, this.userId).getMember(
      project.workspaceId,
      userId,
    );
    if (active)
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Only members who have left the workspace can be removed',
      });
    const removed = await this.members.clearRole(project.workspaceId, projectId, userId);
    if (!removed) throw new TRPCError({ code: 'NOT_FOUND', message: 'Project member not found' });
    return removed;
  }

  async setMemberRole(projectId: string, userId: string, role: ProjectMemberRole | null) {
    const project = await this.assertRole(projectId, ['admin']);
    if (!project.workspaceId)
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Project members require a workspace' });
    const member =
      role === null
        ? await this.members.clearRole(project.workspaceId, projectId, userId)
        : await this.members.add({ projectId, userId, role, addedByUserId: this.userId });
    if (role !== null && !member)
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Select an active member of this project workspace',
      });
    return member;
  }

  private normalizeOrigins(input: string[]) {
    if (input.length === 0)
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'invalidOrigin:0:invalid' });
    const origins = input.map((value, index) => {
      const result = normalizeSiteOrigin(value);
      if (!result.ok) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `invalidOrigin:${index}:${result.reason}`,
        });
      }
      return result.origin;
    });
    return [...new Set(origins)];
  }

  private async assertRole(
    projectId: string,
    roles: readonly ProjectMemberRole[],
  ): Promise<ProjectReviewScope> {
    const project = await findProjectReviewScope(this.db, projectId);
    if (!project) throw new TRPCError({ code: 'NOT_FOUND', message: 'Project not found' });
    const role = await resolveProjectReviewRole(this.db, this.userId, project);
    if (!role || !roles.includes(role)) {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'Cannot manage review access' });
    }
    return project;
  }

  private async findSite(siteId: string) {
    const site = await this.sites.findById(siteId);
    if (!site) throw new TRPCError({ code: 'NOT_FOUND', message: 'Site not found' });
    return site;
  }
}
