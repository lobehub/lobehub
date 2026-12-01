import { MAX_RESOURCE_COLLABORATORS_PER_ADD } from '@lobechat/const';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { adminProcedure } from '@/business/server/adminConsole/permissions';
import {
  AGENT_TRANSFER_PENDING_OWNER_DELETE,
  AgentTransferJobModel,
} from '@/database/models/agentTransferJob';
import { WorkspaceModel } from '@/database/models/workspace';
import { WorkspaceMemberModel } from '@/database/models/workspaceMember';
import type { LobeChatDatabase } from '@/database/type';
import { deviceGateway } from '@/server/services/deviceGateway';

const roleSchema = z.enum(['admin', 'member']);

const workspaceIdSchema = z.string().trim().min(1).max(64);

/** One screenful of picker candidates; the picker asks again on each search. */
const CANDIDATE_LIMIT = 50;

/**
 * A batch add is capped so one confirm cannot enqueue an unbounded transaction.
 * The limit is the one the org UI already enforces for collaborators, so the
 * picker can stop the selection at the same number the procedure would refuse.
 */
const MAX_MEMBERS_PER_ADD = MAX_RESOURCE_COLLABORATORS_PER_ADD;

const candidateQuerySchema = z.string().trim().max(200).optional();

const slugify = (name: string) =>
  name
    .toLowerCase()
    .trim()
    .replaceAll(/[^\d a-z-]+/g, '')
    .replaceAll(/\s+/g, '-')
    .replaceAll(/-+/g, '-')
    .replaceAll(/^-|-$/g, '')
    .slice(0, 60);

const assertWorkspace = async (db: LobeChatDatabase, adminUserId: string, id: string) => {
  const workspace = await new WorkspaceModel(db, adminUserId).findById(id);
  if (!workspace) throw new TRPCError({ code: 'NOT_FOUND', message: 'WORKSPACE_NOT_FOUND' });
  return workspace;
};

/**
 * Workspace management for the admin console (CUST-008 follow-up).
 *
 * Writes go through the same models the workspace UI uses: the admin becomes the
 * creator (`owner`) of a new workspace, and member changes are ordinary
 * membership rows. No parallel permission system is introduced.
 */
export const adminWorkspaceProcedures = {
  listWorkspaces: adminProcedure
    .input(
      z
        .object({
          page: z.number().int().min(1).optional(),
          pageSize: z.number().int().min(1).max(50).optional(),
          q: z.string().trim().max(200).optional(),
        })
        .optional(),
    )
    .query(({ ctx, input }) => ctx.adminModel.listWorkspaces(input ?? {})),

  listWorkspaceMembers: adminProcedure
    .input(z.object({ workspaceId: workspaceIdSchema }))
    .query(async ({ ctx, input }) => {
      await assertWorkspace(ctx.serverDB, ctx.adminUserId, input.workspaceId);
      return ctx.adminModel.listWorkspaceMembers(input.workspaceId);
    }),

  createWorkspace: adminProcedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(255),
        slug: z.string().trim().min(1).max(100).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const model = new WorkspaceModel(ctx.serverDB, ctx.adminUserId);

      let slug = slugify(input.slug ?? input.name) || `workspace-${Date.now().toString(36)}`;
      if (await model.findBySlug(slug)) {
        slug = `${slug}-${Math.random().toString(36).slice(2, 6)}`;
      }

      const workspace = await model.create({ name: input.name, slug });
      return { id: workspace.id, name: workspace.name, slug: workspace.slug };
    }),

  /**
   * Rename a workspace. Deliberately leaves `slug` alone: existing links,
   * bookmarks and stored references are addressed by slug, and a rename is not
   * supposed to break them. Changing a slug is a separate decision.
   */
  renameWorkspace: adminProcedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(255),
        workspaceId: workspaceIdSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspace(ctx.serverDB, ctx.adminUserId, input.workspaceId);

      // `WorkspaceModel.update` addresses the row by id, so the console can
      // rename a workspace it does not own — renaming is not destructive.
      await new WorkspaceModel(ctx.serverDB, ctx.adminUserId).update(input.workspaceId, {
        name: input.name,
      });

      const updated = await assertWorkspace(ctx.serverDB, ctx.adminUserId, input.workspaceId);
      return { id: updated.id, name: updated.name, slug: updated.slug };
    }),

  /**
   * Delete a workspace. Irreversible, so every side effect is handled here:
   *
   * 1. owner-only — `WorkspaceModel.delete` scopes its `DELETE` to
   *    `primaryOwnerId = acting user`, which would silently remove 0 rows when
   *    an admin deletes someone else's workspace. Refuse loudly instead of
   *    reporting a success that changed nothing.
   * 2. pending agent-TRANSFER — checked *before* anything mutates, so a refusal
   *    leaves the workspace, its devices and its connections untouched.
   * 3. workspace devices — each row is its own enrollment, so close the
   *    `workspace:<id>` connection first (best effort: an offline machine
   *    cannot answer, and deleting the row is what revokes access), then drop
   *    the row. Admin-created shares (`share_origin = 'admin'`) go with it.
   * 4. members, teams, agents and the rest cascade from `workspaces.id`; only
   *    the device rows need this explicit step because their connection state
   *    lives outside the database.
   */
  deleteWorkspace: adminProcedure
    .input(z.object({ workspaceId: workspaceIdSchema }))
    .mutation(async ({ ctx, input }) => {
      const workspace = await assertWorkspace(ctx.serverDB, ctx.adminUserId, input.workspaceId);

      if (workspace.primaryOwnerId !== ctx.adminUserId) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'NOT_WORKSPACE_OWNER' });
      }

      if (
        await AgentTransferJobModel.hasPendingJobTouchingWorkspace(ctx.serverDB, input.workspaceId)
      ) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: AGENT_TRANSFER_PENDING_OWNER_DELETE,
        });
      }

      // `environments.workspace_id` is `onDelete: 'restrict'`: the row cannot
      // vanish while its builds live on the execution plane. Checked here, with
      // the transfer guard, so the refusal happens before any device is
      // unenrolled — a failure after the loop would leave a workspace whose
      // machines are already detached.
      if (await ctx.adminModel.hasWorkspaceEnvironments(input.workspaceId)) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'WORKSPACE_HAS_ENVIRONMENTS',
        });
      }

      const deviceRows = await ctx.adminModel.listWorkspaceDeviceRows(input.workspaceId);
      for (const row of deviceRows) {
        try {
          await deviceGateway.unenrollWorkspace({
            deviceId: row.deviceId,
            userId: row.userId,
            workspaceId: input.workspaceId,
          });
        } catch {
          // Best effort: the row deletion below is the authorization boundary.
        }
        await ctx.adminModel.deleteWorkspaceDeviceRow(input.workspaceId, row.deviceId);
      }

      await new WorkspaceModel(ctx.serverDB, ctx.adminUserId).delete(input.workspaceId);

      return { removedDevices: deviceRows.length, success: true as const };
    }),

  /**
   * Add one member by email or username. Kept for API compatibility; the
   * admin console picker uses `addWorkspaceMembers` so several people land in
   * one confirm.
   */
  addWorkspaceMember: adminProcedure
    .input(
      z.object({
        identity: z.string().trim().min(1).max(200),
        role: roleSchema.default('member'),
        workspaceId: workspaceIdSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspace(ctx.serverDB, ctx.adminUserId, input.workspaceId);

      const user = await ctx.adminModel.findUserByIdentity(input.identity);
      if (!user) throw new TRPCError({ code: 'NOT_FOUND', message: 'USER_NOT_FOUND' });

      const model = new WorkspaceMemberModel(ctx.serverDB, ctx.adminUserId);
      const existing = await model.getMember(input.workspaceId, user.id);
      if (existing && !existing.deletedAt) {
        throw new TRPCError({ code: 'CONFLICT', message: 'ALREADY_A_MEMBER' });
      }

      const member = await model.addMember({
        role: input.role,
        userId: user.id,
        workspaceId: input.workspaceId,
      });
      return { role: member.role, userId: member.userId };
    }),

  /**
   * Accounts the picker can offer for one workspace: everyone who is not
   * already an active member. An empty `q` returns the first page so the picker
   * is browsable before anything is typed.
   */
  searchWorkspaceMemberCandidates: adminProcedure
    .input(z.object({ q: candidateQuerySchema, workspaceId: workspaceIdSchema }))
    .query(async ({ ctx, input }) => {
      await assertWorkspace(ctx.serverDB, ctx.adminUserId, input.workspaceId);
      return ctx.adminModel.listUserCandidates({
        excludeWorkspaceId: input.workspaceId,
        limit: CANDIDATE_LIMIT,
        q: input.q,
      });
    }),

  addWorkspaceMembers: adminProcedure
    .input(
      z.object({
        role: roleSchema.default('member'),
        userIds: z.array(z.string().trim().min(1)).min(1).max(MAX_MEMBERS_PER_ADD),
        workspaceId: workspaceIdSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspace(ctx.serverDB, ctx.adminUserId, input.workspaceId);

      // The picker already hides current members and the owner, but two admins
      // can race on the same workspace. Re-check against the active roster in
      // one statement so a duplicate is a clear refusal, not a silent upsert
      // that quietly rewrites someone's role.
      const roster = await ctx.adminModel.listWorkspaceMembers(input.workspaceId);
      const ownerId = roster.find((member) => member.role === 'owner')?.userId;
      const activeIds = new Set(
        roster.filter((member) => member.role !== 'owner').map((member) => member.userId),
      );

      const targetIds = [...new Set(input.userIds.map((id) => id.trim()).filter(Boolean))].filter(
        (id) => id !== ownerId,
      );

      if (targetIds.length === 0) return { added: 0, skipped: 0 };

      if (targetIds.some((id) => activeIds.has(id))) {
        throw new TRPCError({ code: 'CONFLICT', message: 'ALREADY_A_MEMBER' });
      }

      const accounts = await ctx.adminModel.findUsersByIds(targetIds);
      if (accounts.length !== targetIds.length) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'USER_NOT_FOUND' });
      }

      const model = new WorkspaceMemberModel(ctx.serverDB, ctx.adminUserId);
      for (const userId of targetIds) {
        await model.addMember({ role: input.role, userId, workspaceId: input.workspaceId });
      }

      return { added: targetIds.length, skipped: input.userIds.length - targetIds.length };
    }),

  updateWorkspaceMemberRole: adminProcedure
    .input(
      z.object({
        role: roleSchema,
        userId: z.string().trim().min(1),
        workspaceId: workspaceIdSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertWorkspace(ctx.serverDB, ctx.adminUserId, input.workspaceId);
      await assertNotOwner(ctx, input.workspaceId, input.userId, 'OWNER_ROLE_IMMUTABLE');
      await new WorkspaceMemberModel(ctx.serverDB, ctx.adminUserId).updateMemberRole(
        input.workspaceId,
        input.userId,
        input.role,
      );
      return { success: true };
    }),

  removeWorkspaceMember: adminProcedure
    .input(z.object({ userId: z.string().trim().min(1), workspaceId: workspaceIdSchema }))
    .mutation(async ({ ctx, input }) => {
      await assertWorkspace(ctx.serverDB, ctx.adminUserId, input.workspaceId);
      await assertNotOwner(ctx, input.workspaceId, input.userId, 'OWNER_CANNOT_BE_REMOVED');
      await new WorkspaceMemberModel(ctx.serverDB, ctx.adminUserId).removeMember(
        input.workspaceId,
        input.userId,
      );
      return { success: true };
    }),
};

/**
 * The workspace owner is the billing-bound `primaryOwnerId` and the database
 * enforces at most one active `owner` row per workspace. Ownership transfer is
 * an owner-initiated operation upstream, so the console treats the owner as
 * read-only: you can add/remove admins and members, not swap the owner.
 */
const assertNotOwner = async (
  ctx: { adminModel: { listWorkspaceMembers: (id: string) => Promise<any[]> } },
  workspaceId: string,
  userId: string,
  message: string,
) => {
  const members = await ctx.adminModel.listWorkspaceMembers(workspaceId);
  const target = members.find((member) => member.userId === userId);
  if (!target) throw new TRPCError({ code: 'NOT_FOUND', message: 'MEMBER_NOT_FOUND' });
  if (target.role === 'owner') throw new TRPCError({ code: 'BAD_REQUEST', message });
};
