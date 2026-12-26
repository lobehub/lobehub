// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import {
  acceptances,
  agents,
  projectAgents,
  projects,
  users,
  verifyRuns,
  workspaceMembers,
  workspaces,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { PROJECT_CREATOR_TRANSFER_FIRST, PROJECT_PRIVATE_TRANSFER } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ProjectModel } from '@/database/models/project';
import { WorkspaceMemberModel } from '@/database/models/workspaceMember';
import {
  cleanupTestUser,
  createTestAgent,
  createTestUser,
} from '@/server/routers/lambda/__tests__/integration/setup';

import { ProjectReviewService } from './index';

describe('ProjectReviewService', () => {
  let db: LobeChatDatabase;
  let ownerId: string;
  let adminId: string;
  let memberId: string;
  let guestId: string;
  let projectId: string;
  let workspaceId: string;

  const as = (userId: string) => new ProjectReviewService(db, userId);

  beforeEach(async () => {
    db = await getTestDB();
    ownerId = await createTestUser(db);
    adminId = await createTestUser(db);
    memberId = await createTestUser(db);
    guestId = await createTestUser(db);
    await db
      .update(users)
      .set({ email: 'alex@studio-north.co', fullName: 'Alex' })
      .where(eq(users.id, guestId));
    await db.update(users).set({ fullName: 'Innei' }).where(eq(users.id, ownerId));

    const [workspace] = await db
      .insert(workspaces)
      .values({ name: 'Fieldnotes', primaryOwnerId: ownerId, slug: `ws-${ownerId}` })
      .returning();
    workspaceId = workspace.id;
    await db.insert(workspaceMembers).values([
      { role: 'owner', userId: ownerId, workspaceId },
      { role: 'admin', userId: adminId, workspaceId },
      { role: 'member', userId: memberId, workspaceId },
    ]);
    const project = await new ProjectModel(db, ownerId, workspaceId).create({
      coordinatorAgentId: await createTestAgent(db, ownerId),
      identifier: 'SITE',
      name: 'Fieldnotes 官网',
    });
    projectId = project.id;
  });

  afterEach(async () => {
    for (const id of [guestId, memberId, adminId, ownerId]) await cleanupTestUser(db, id);
  });

  describe('sites', () => {
    it('creates a site with normalized origins and a private standing review for it', async () => {
      const site = await as(ownerId).createSite(projectId, {
        name: 'Marketing site',
        origins: ['HTTPS://Fieldnotes.app/', 'https://*.fieldnotes.app'],
      });

      expect(site.origins).toEqual(['https://fieldnotes.app', 'https://*.fieldnotes.app']);
      expect(site.workspaceId).toBe(workspaceId);

      const [acceptance] = await db
        .select()
        .from(acceptances)
        .where(eq(acceptances.id, site.acceptanceId!));
      expect(acceptance).toMatchObject({
        metadata: { title: 'Site review · Marketing site' },
        projectId,
        status: 'delivered',
        subjectId: site.id,
        subjectType: 'site',
        visibility: 'private',
        workspaceId,
      });
      const runs = await db
        .select()
        .from(verifyRuns)
        .where(eq(verifyRuns.acceptanceId, acceptance.id));
      expect(runs).toEqual([
        expect.objectContaining({
          metadata: { previewUrl: 'https://fieldnotes.app' },
          roundIndex: 1,
        }),
      ]);
    });

    it('leaves the preview unset when every origin is a wildcard', async () => {
      const site = await as(ownerId).createSite(projectId, {
        name: 'Previews',
        origins: ['https://*.fieldnotes.app'],
      });
      const runs = await db
        .select()
        .from(verifyRuns)
        .where(eq(verifyRuns.acceptanceId, site.acceptanceId!));
      expect(runs[0].metadata?.previewUrl).toBeUndefined();
    });

    it('rejects an invalid origin and says which one', async () => {
      await expect(
        as(ownerId).createSite(projectId, {
          name: 'Bad',
          origins: ['https://fieldnotes.app', 'https://*.vercel.app'],
        }),
      ).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: 'invalidOrigin:1:sharedHostWildcard',
      });
    });

    it('moves the standing preview with the registered origins', async () => {
      const service = as(ownerId);
      const site = await service.createSite(projectId, {
        name: 'Marketing site',
        origins: ['https://fieldnotes.app'],
      });
      const preview = async () => {
        const [run] = await db
          .select()
          .from(verifyRuns)
          .where(eq(verifyRuns.acceptanceId, site.acceptanceId!));
        return run.metadata?.previewUrl;
      };

      await service.updateSite(site.id, { origins: ['https://www.fieldnotes.app'] });
      expect(await preview()).toBe('https://www.fieldnotes.app');

      await service.updateSite(site.id, { origins: ['https://*.fieldnotes.app'] });
      expect(await preview()).toBeUndefined();

      await service.updateSite(site.id, {
        origins: ['https://*.fieldnotes.app', 'https://fieldnotes.app'],
      });
      expect(await preview()).toBe('https://fieldnotes.app');

      await service.updateSite(site.id, { name: 'Landing pages' });
      expect(await preview()).toBe('https://fieldnotes.app');
    });

    it('renames the standing review with the site and deletes both together', async () => {
      const service = as(ownerId);
      const site = await service.createSite(projectId, {
        name: 'Marketing site',
        origins: ['https://fieldnotes.app'],
      });

      await service.updateSite(site.id, { name: 'Landing pages' });
      const [renamed] = await db
        .select()
        .from(acceptances)
        .where(eq(acceptances.id, site.acceptanceId!));
      expect(renamed.metadata).toMatchObject({ title: 'Site review · Landing pages' });

      await service.deleteSite(site.id);
      expect(await service.listSites(projectId)).toEqual([]);
      expect(
        await db.select().from(acceptances).where(eq(acceptances.id, site.acceptanceId!)),
      ).toEqual([]);
    });

    it('lets writable members edit sites and keeps viewers read-only', async () => {
      await expect(
        as(adminId).createSite(projectId, { name: 'A', origins: ['https://a.fieldnotes.app'] }),
      ).resolves.toBeTruthy();
      await expect(
        as(memberId).createSite(projectId, {
          name: 'Member site',
          origins: ['https://m.fieldnotes.app'],
        }),
      ).resolves.toBeTruthy();
      await db
        .update(workspaceMembers)
        .set({ role: 'viewer' })
        .where(eq(workspaceMembers.userId, memberId));
      await expect(as(memberId).listSites(projectId)).resolves.toHaveLength(2);
      await expect(
        as(memberId).createSite(projectId, { name: 'B', origins: ['https://b.fieldnotes.app'] }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it("keeps a private project's sites to its creator", async () => {
      await db.update(projects).set({ visibility: 'private' }).where(eq(projects.id, projectId));
      const site = await as(ownerId).createSite(projectId, {
        name: 'Marketing site',
        origins: ['https://fieldnotes.app'],
      });

      for (const userId of [adminId, memberId]) {
        const service = as(userId);
        await expect(service.listSites(projectId)).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await expect(
          service.createSite(projectId, { name: 'X', origins: ['https://x.fieldnotes.app'] }),
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await expect(
          service.updateSite(site.id, { origins: ['https://elsewhere.example'] }),
        ).rejects.toMatchObject({ code: 'FORBIDDEN' });
        await expect(service.deleteSite(site.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      }
      await expect(as(ownerId).listSites(projectId)).resolves.toEqual([
        expect.objectContaining({ id: site.id, origins: ['https://fieldnotes.app'] }),
      ]);
    });
  });

  describe('members', () => {
    it('stores only role overrides and clearing one restores inheritance', async () => {
      const service = as(ownerId);
      expect((await service.listMembers(projectId)).members).toEqual([]);
      const member = await service.setMemberRole(projectId, memberId, 'viewer');
      expect(member).toMatchObject({ userId: memberId, role: 'viewer' });
      const result = await service.listMembers(projectId);
      expect(result.workspaceId).toBe(workspaceId);
      expect(result.members).toEqual([
        expect.objectContaining({ userId: memberId, role: 'viewer' }),
      ]);
      expect(result.availableMembers.map((person) => person.userId)).not.toContain(memberId);
      await service.setMemberRole(projectId, memberId, 'admin');
      expect((await service.listMembers(projectId)).members[0].role).toBe('admin');
      await service.setMemberRole(projectId, memberId, null);
      expect((await service.listMembers(projectId)).members).toEqual([]);
    });

    it('rejects outsiders and soft-deleted workspace members', async () => {
      await expect(as(ownerId).setMemberRole(projectId, guestId, 'member')).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
      await db
        .update(workspaceMembers)
        .set({ deletedAt: new Date() })
        .where(eq(workspaceMembers.userId, memberId));
      await expect(as(ownerId).setMemberRole(projectId, memberId, 'member')).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
      expect(
        (await as(ownerId).listMembers(projectId)).availableMembers.map((person) => person.userId),
      ).not.toContain(memberId);
    });

    it('does not offer member management on a personal project', async () => {
      const personal = await new ProjectModel(db, ownerId).create({
        coordinatorAgentId: await createTestAgent(db, ownerId),
        identifier: 'MEP',
        name: 'Personal',
      });
      expect(await as(ownerId).listMembers(personal.id)).toMatchObject({
        workspaceId: null,
        members: [],
        availableMembers: [],
      });
      await expect(
        as(ownerId).setMemberRole(personal.id, memberId, 'member'),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });

    it('requires the effective project admin role to manage members', async () => {
      await expect(as(memberId).listMembers(projectId)).rejects.toBeInstanceOf(TRPCError);
      await expect(as(guestId).setMemberRole(projectId, memberId, 'member')).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await as(ownerId).setMemberRole(projectId, memberId, 'admin');
      await expect(as(memberId).listMembers(projectId)).resolves.toBeTruthy();
      await as(ownerId).setMemberRole(projectId, adminId, 'viewer');
      await expect(as(adminId).listMembers(projectId)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('flags role overrides left behind by members who are no longer in the workspace', async () => {
      await as(ownerId).setMemberRole(projectId, memberId, 'admin');
      await db
        .update(workspaceMembers)
        .set({ deletedAt: new Date() })
        .where(eq(workspaceMembers.userId, memberId));

      const result = await as(ownerId).listMembers(projectId);
      expect(result.creatorLeft).toBe(false);
      expect(result.members).toEqual([
        expect.objectContaining({ left: true, user: null, userId: memberId }),
      ]);
      // The account still names who is being removed.
      await db.update(users).set({ fullName: 'Former Teammate' }).where(eq(users.id, memberId));
      expect((await as(ownerId).listMembers(projectId)).members[0].formerProfile).toMatchObject({
        name: 'Former Teammate',
      });
      // A leftover row grants nothing.
      await expect(as(memberId).listMembers(projectId)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    });
  });

  describe('transfer and removal', () => {
    const leave = (userId: string) =>
      new WorkspaceMemberModel(db, ownerId).removeMember(workspaceId, userId);
    const ownerOf = async (id: string) =>
      (await db.select({ userId: projects.userId }).from(projects).where(eq(projects.id, id)))[0]
        .userId;

    it('hands the project to an active member, and the creator who left can be dropped only then', async () => {
      await leave(ownerId);
      expect((await as(adminId).listMembers(projectId)).creatorLeft).toBe(true);

      await expect(as(adminId).removeMember(projectId, ownerId)).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
        message: PROJECT_CREATOR_TRANSFER_FIRST,
      });

      await expect(as(adminId).transferProject(projectId, memberId)).resolves.toMatchObject({
        id: projectId,
        userId: memberId,
      });
      expect(await ownerOf(projectId)).toBe(memberId);
      const after = await as(adminId).listMembers(projectId);
      expect(after.creatorLeft).toBe(false);
      // The former creator has no project record left, so nothing of them remains to remove.
      expect(after.members).toEqual([]);
    });

    it('keeps the previous creator on their existing project role', async () => {
      await as(ownerId).setMemberRole(projectId, ownerId, 'viewer');
      await as(ownerId).transferProject(projectId, adminId);
      expect((await as(adminId).listMembers(projectId)).members).toEqual([
        expect.objectContaining({ left: false, role: 'viewer', userId: ownerId }),
      ]);
    });

    it('lets an active creator hand over their own project without the admin role', async () => {
      const own = await new ProjectModel(db, memberId, workspaceId).create({
        coordinatorAgentId: await createTestAgent(db, memberId),
        identifier: 'MINE',
        name: 'Mine',
      });
      await expect(as(memberId).transferProject(own.id, adminId)).resolves.toMatchObject({
        userId: adminId,
      });
      // Once handed over, the member is no longer allowed to move it again.
      await expect(as(memberId).transferProject(own.id, memberId)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    });

    it('ignores the per-user indexes, which only bind personal projects', async () => {
      await new ProjectModel(db, memberId).create({
        coordinatorAgentId: await createTestAgent(db, memberId),
        identifier: 'SITE',
        name: 'Personal SITE',
      });
      await expect(as(ownerId).transferProject(projectId, memberId)).resolves.toMatchObject({
        userId: memberId,
      });
    });

    it('rejects a transfer to someone outside the workspace, someone who left, or the creator', async () => {
      await expect(as(ownerId).transferProject(projectId, guestId)).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
      await leave(memberId);
      await expect(as(ownerId).transferProject(projectId, memberId)).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
      await expect(as(ownerId).transferProject(projectId, ownerId)).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
      expect(await ownerOf(projectId)).toBe(ownerId);
    });

    it('refuses a workspace viewer, who could not edit the project or hand it back', async () => {
      await db
        .update(workspaceMembers)
        .set({ role: 'viewer' })
        .where(eq(workspaceMembers.userId, memberId));
      await expect(as(ownerId).transferProject(projectId, memberId)).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
      expect(await ownerOf(projectId)).toBe(ownerId);
    });

    it('refuses a private project, whose private resources would stay with the creator', async () => {
      await db.update(projects).set({ visibility: 'private' }).where(eq(projects.id, projectId));
      await expect(as(ownerId).transferProject(projectId, memberId)).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: PROJECT_PRIVATE_TRANSFER,
      });
      expect(await ownerOf(projectId)).toBe(ownerId);
    });

    it('refuses a public project that still binds a private agent', async () => {
      const [agent] = await db
        .insert(agents)
        .values({ title: 'Helper', userId: ownerId, visibility: 'private', workspaceId })
        .returning();
      await db.insert(projectAgents).values({ agentId: agent.id, projectId, workspaceId });
      await expect(as(ownerId).transferProject(projectId, memberId)).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: PROJECT_PRIVATE_TRANSFER,
      });
      expect(await ownerOf(projectId)).toBe(ownerId);
    });

    it('lists who a creator without the admin role can hand their project to', async () => {
      const own = await new ProjectModel(db, memberId, workspaceId).create({
        coordinatorAgentId: await createTestAgent(db, memberId),
        identifier: 'MINE',
        name: 'Mine',
      });
      await expect(as(memberId).listMembers(own.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await db
        .update(workspaceMembers)
        .set({ role: 'viewer' })
        .where(eq(workspaceMembers.userId, adminId));

      const candidates = await as(memberId).listTransferCandidates(own.id);
      // Active, not a viewer, not the owner; outsiders never appear.
      expect(candidates.map((person) => person.userId)).toEqual([ownerId]);
      await expect(as(adminId).listTransferCandidates(own.id)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(as(guestId).listTransferCandidates(own.id)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    });

    it('does not transfer a personal project', async () => {
      const personal = await new ProjectModel(db, ownerId).create({
        coordinatorAgentId: await createTestAgent(db, ownerId),
        identifier: 'MEP',
        name: 'Personal',
      });
      await expect(as(ownerId).transferProject(personal.id, memberId)).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
      await expect(as(ownerId).removeMember(personal.id, memberId)).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
    });

    it('removes a member who left and refuses active members or missing records', async () => {
      await as(ownerId).setMemberRole(projectId, memberId, 'admin');
      await expect(as(ownerId).removeMember(projectId, memberId)).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
      await db
        .update(workspaceMembers)
        .set({ deletedAt: new Date() })
        .where(eq(workspaceMembers.userId, memberId));

      await expect(as(ownerId).removeMember(projectId, memberId)).resolves.toMatchObject({
        userId: memberId,
      });
      expect((await as(ownerId).listMembers(projectId)).members).toEqual([]);
      await expect(as(ownerId).removeMember(projectId, memberId)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    it('refuses to remove the creator even while they are still in the workspace', async () => {
      await expect(as(adminId).removeMember(projectId, ownerId)).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
      });
    });

    it('requires the project admin role to transfer or remove', async () => {
      await as(ownerId).setMemberRole(projectId, memberId, 'admin');
      await db
        .update(workspaceMembers)
        .set({ deletedAt: new Date() })
        .where(eq(workspaceMembers.userId, memberId));
      await as(ownerId).setMemberRole(projectId, adminId, 'member');

      await expect(as(adminId).transferProject(projectId, adminId)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(as(adminId).removeMember(projectId, memberId)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(as(guestId).transferProject(projectId, guestId)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(as(guestId).removeMember(projectId, memberId)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(await ownerOf(projectId)).toBe(ownerId);
    });
  });

  describe('scoping', () => {
    it('keeps a project override scoped to its project', async () => {
      const service = as(ownerId);
      await service.setMemberRole(projectId, memberId, 'admin');
      const other = await new ProjectModel(db, ownerId, workspaceId).create({
        coordinatorAgentId: await createTestAgent(db, ownerId),
        identifier: 'OTH',
        name: 'Other',
      });
      await expect(as(memberId).setMemberRole(other.id, adminId, 'viewer')).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(as(memberId).setMemberRole(other.id, adminId, null)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    });
  });
});
