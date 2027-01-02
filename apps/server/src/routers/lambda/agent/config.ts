import { DEFAULT_AGENT_CONFIG, INBOX_SESSION_ID } from '@lobechat/const';
import {
  AGENT_PERMISSION_POLICY_KEYS,
  AgentPluginModeSchema,
  isSharedExecutionTargetAgent,
  SHARED_EXECUTION_TARGETS,
} from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { DeviceModel } from '@/database/models/device';
import { UserModel } from '@/database/models/user';
import { router } from '@/libs/trpc/lambda';
import {
  InboxNotProvisionedError,
  resolveAgentReference,
} from '@/server/services/agent/resolveReference';
import { resolveCanManage } from '@/server/services/aiAgent/pipeline/resolveRunAgentConfig';
import { setAgentHarness } from '@/server/services/goAgentRuntime/harness';
import { assertCanEditResource } from '@/server/services/resourcePermission';
import { isWorkspacePrimaryOwner } from '@/server/services/workspacePermission';

import { assertCanUseConversationTargets } from '../_helpers/conversationResourceGuard';
import { getResourceConfigAccess, redactAgentConfig } from '../_helpers/resourceConfigGuard';
import { agentProcedure } from './procedures';

const getAgentPermissionPolicyPatch = (value: Record<string, unknown>) => {
  const agencyConfig = value.agencyConfig;

  return isRecord(agencyConfig) && AGENT_PERMISSION_POLICY_KEYS.some((key) => key in agencyConfig)
    ? agencyConfig
    : null;
};

const stripAgentPermissionPolicies = (value: Record<string, unknown>) => {
  const policyPatch = getAgentPermissionPolicyPatch(value);
  if (!policyPatch) return value;

  const {
    executionTargetSelectionPolicy: _executionTargetSelectionPolicy,
    modelSelectionPolicy: _modelSelectionPolicy,
    topicSharePolicy: _topicSharePolicy,
    workingDirectorySelectionPolicy: _workingDirectorySelectionPolicy,
    ...safeAgencyConfig
  } = policyPatch;

  return { ...value, agencyConfig: safeAgencyConfig };
};

/**
 * The profile view drops device ids, but a public Workspace Agent's bound
 * device is the one target every member runs on and switches in the device
 * picker, which already lists the workspace's public devices. Without its id
 * the picker shows "Unknown device" and cannot mark the active row, so put it
 * back — only when it is a public device of the agent's workspace. Any other
 * binding (a private or foreign device, a private or personal agent) stays
 * behind edit access.
 */
const withSharedBoundDevice = async <T extends Record<string, any>>(
  ctx: { serverDB: Parameters<typeof getResourceConfigAccess>[0]['db']; userId: string },
  config: T,
  redacted: T,
): Promise<T> => {
  const boundDeviceId = config.agencyConfig?.boundDeviceId;
  if (typeof boundDeviceId !== 'string' || !boundDeviceId) return redacted;
  if (!isSharedExecutionTargetAgent(config)) return redacted;

  const device = await new DeviceModel(
    ctx.serverDB,
    ctx.userId,
    config.workspaceId,
  ).findWorkspaceDeviceById(boundDeviceId);
  if (device?.visibility !== 'public') return redacted;

  return { ...redacted, agencyConfig: { ...redacted.agencyConfig, boundDeviceId } };
};

const protectAgentConfig = async <T extends Record<string, any>>(
  ctx: {
    serverDB: Parameters<typeof getResourceConfigAccess>[0]['db'];
    userId: string;
    workspaceId?: string | null;
    workspacePermissionCodes?: string[];
  },
  agentId: string,
  config: T | null | undefined,
): Promise<T | null> => {
  if (!config) return null;

  const access = await getResourceConfigAccess(
    {
      db: ctx.serverDB,
      grantedPermissions: ctx.workspacePermissionCodes,
      userId: ctx.userId,
      workspaceId: ctx.workspaceId,
    },
    'agent',
    agentId,
  );

  if (access === 'none') return null;
  return access === 'profile'
    ? withSharedBoundDevice(ctx, config, redactAgentConfig(config))
    : config;
};

export const configRouter = router({
  getAgentConfig: agentProcedure
    .input(
      z.object({
        sessionId: z.string(),
      }),
    )
    .query(async ({ input, ctx }) => {
      if (input.sessionId === INBOX_SESSION_ID || input.sessionId === 'ssn_inbox') {
        try {
          const resolved = await resolveAgentReference(
            input.sessionId,
            ctx.serverDB,
            ctx.userId,
            ctx.workspaceId ?? undefined,
          );
          const config = await ctx.agentService.getAgentConfigById(resolved.agentId);
          return protectAgentConfig(ctx, resolved.agentId, config);
        } catch (error) {
          if (!(error instanceof TRPCError) || !(error.cause instanceof InboxNotProvisionedError))
            throw error;
          const user = await UserModel.findById(ctx.serverDB, ctx.userId);
          if (!user) return DEFAULT_AGENT_CONFIG;
          const config = await ctx.agentService.getBuiltinAgent(INBOX_SESSION_ID);
          return config?.id ? protectAgentConfig(ctx, config.id, config) : config;
        }
      }

      const { agentId } = await resolveAgentReference(
        input.sessionId,
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      );
      const config = await ctx.agentService.getAgentConfigById(agentId);
      return protectAgentConfig(ctx, agentId, config);
    }),
  getAgentConfigById: agentProcedure
    .input(
      z.object({
        agentId: z.string(),
      }),
    )
    .query(async ({ input, ctx }) => {
      let agentId: string;
      try {
        ({ agentId } = await resolveAgentReference(
          input.agentId,
          ctx.serverDB,
          ctx.userId,
          ctx.workspaceId ?? undefined,
        ));
      } catch (error) {
        // An id outside the caller's scope (deleted, or another member's
        // private agent) settles as `null`, the same "not found or no access"
        // answer `protectAgentConfig` gives. The client renders that as a
        // terminal 404 instead of a retryable load failure.
        if (error instanceof TRPCError && error.code === 'NOT_FOUND') return null;
        throw error;
      }
      const config = await ctx.agentService.getAgentConfigById(agentId);
      return protectAgentConfig(ctx, agentId, config);
    }),
  /**
   * Get a builtin agent by slug, creating it if it doesn't exist.
   * This is a generic interface for all builtin agents (page-copilot, inbox, etc.)
   */
  getBuiltinAgent: agentProcedure
    .input(
      z.object({
        slug: z.string(),
      }),
    )
    .query(async ({ input, ctx }) => {
      const config = await ctx.agentService.getBuiltinAgent(input.slug);
      return config?.id ? protectAgentConfig(ctx, config.id, config) : config;
    }),
  /** The same for every plugin and skill at once, for a page that lists the whole library. */
  getAllPluginModes: agentProcedure.query(async ({ ctx }) => ctx.agentModel.listAllPluginModes()),
  /**
   * Which of the caller's own agents carry a plugin or skill (`pinned` or
   * `disabled`), in one query over `plugins` instead of a full config per agent.
   */
  getPluginAgentModes: agentProcedure
    .input(z.object({ identifier: z.string().min(1) }))
    .query(async ({ input, ctx }) => ctx.agentModel.listPluginModes(input.identifier)),
  /**
   * Sets a plugin or skill's mode on the caller's own agents in one atomic
   * write. `auto` removes it; without `agentIds` it removes it from every own
   * agent carrying it.
   */
  setPluginMode: agentProcedure
    .use(withScopedPermission('agent:update'))
    .input(
      z
        .object({
          agentIds: z.array(z.string()).max(500).optional(),
          identifier: z.string().min(1),
          mode: AgentPluginModeSchema,
        })
        .refine((input) => input.mode === 'auto' || !!input.agentIds, {
          message: 'agentIds is required unless removing',
          path: ['agentIds'],
        }),
    )
    .mutation(async ({ input, ctx }) =>
      ctx.agentModel.setPluginMode(input.identifier, input.mode, input.agentIds),
    ),
  /**
   * Set the ONE execution target of a public Workspace Agent — the device
   * switcher's write path. That target is workspace-wide: every member's runs,
   * member cards and presence follow the shared row, so a pick here changes it
   * for everyone (personal overrides no longer apply; see
   * `isSharedExecutionTargetAgent`).
   *
   * Deliberately narrower than `updateAgentConfig`: anyone who may use the
   * agent may switch it while its selection policy is `member`, without edit
   * access to the rest of the config; under `fixed` only its author or a
   * Workspace admin may. Only shared targets are accepted — `local` and
   * devices that are not public in the workspace would send every member's
   * requests to one person's machine.
   */
  updateAgentExecutionTarget: agentProcedure
    .input(
      z.object({
        agentId: z.string(),
        boundDeviceId: z.string().optional(),
        executionTarget: z.enum(SHARED_EXECUTION_TARGETS),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const { agentId } = await resolveAgentReference(
        input.agentId,
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      );
      await assertCanUseConversationTargets(
        {
          db: ctx.serverDB,
          grantedPermissions: (ctx as { workspacePermissionCodes?: string[] })
            .workspacePermissionCodes,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        },
        [{ agentId }],
      );

      const agent = await ctx.agentModel.getAgentToolPolicy(agentId);
      if (!agent) throw new TRPCError({ code: 'NOT_FOUND', message: 'Agent not found' });
      if (!isSharedExecutionTargetAgent(agent)) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Only a public Workspace Agent has a shared execution target.',
        });
      }

      if (agent.agencyConfig?.executionTargetSelectionPolicy === 'fixed') {
        const canManage = await resolveCanManage(
          { db: ctx.serverDB, userId: ctx.userId },
          agent,
          agent.workspaceId ?? undefined,
          true,
        );
        if (!canManage) {
          throw new TRPCError({
            cause: { data: { code: 'SharedExecutionTargetLocked' } },
            code: 'FORBIDDEN',
            message: "Only the agent's author or a Workspace admin may change its device.",
          });
        }
      }

      if (input.executionTarget === 'device') {
        if (!input.boundDeviceId) {
          throw new TRPCError({
            cause: { data: { code: 'FixedAgentRequiresDeviceTarget' } },
            code: 'BAD_REQUEST',
            message: 'A device target requires a bound device.',
          });
        }
        const device = await new DeviceModel(
          ctx.serverDB,
          ctx.userId,
          agent.workspaceId ?? undefined,
        ).findWorkspaceDeviceById(input.boundDeviceId);
        if (device?.visibility !== 'public') {
          throw new TRPCError({
            cause: { data: { code: 'FixedAgentRequiresPublicWorkspaceDevice' } },
            code: 'PRECONDITION_FAILED',
            message: 'A shared device target must be a public device of the same workspace.',
          });
        }
      }

      const result = await ctx.agentService.updateAgentConfig(agentId, {
        agencyConfig: {
          executionTarget: input.executionTarget,
          ...(input.executionTarget === 'device' ? { boundDeviceId: input.boundDeviceId } : {}),
        },
      });

      // Callers here only need use access, so the returned agent goes through
      // the same read guard as `getAgentConfigById`: a use-only member gets the
      // profile view, never prompts, tools or provider settings.
      if (!result?.agent) return result;
      return { ...result, agent: await protectAgentConfig(ctx, agentId, result.agent) };
    }),
  /**
   * Choose which engine the topics of this agent use, for everyone who uses it. A client from before
   * there were three options sends `enabled`.
   */
  setAgentHarness: agentProcedure
    .use(withScopedPermission('agent:update'))
    .input(
      z.union([
        z.object({ agentId: z.string(), mode: z.enum(['always-new', 'always-old', 'new-topics']) }),
        z.object({ agentId: z.string(), enabled: z.boolean() }),
      ]),
    )
    .mutation(async ({ input, ctx }) => {
      const { agentId } = await resolveAgentReference(
        input.agentId,
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      );
      await assertCanEditResource({
        db: ctx.serverDB,
        resourceId: agentId,
        resourceType: 'agent',
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
      });
      return setAgentHarness(ctx.serverDB, {
        actor: { by: ctx.userId, source: 'user' },
        agentId,
        ...('mode' in input ? { mode: input.mode } : { enabled: input.enabled }),
      });
    }),
  updateAgentConfig: agentProcedure
    .use(withScopedPermission('agent:update'))
    .input(
      z.object({
        agentId: z.string(),
        // Transport-only opt-in; old clients send cached complete device maps.
        replaceWorkingDirDeviceIds: z.array(z.string()).optional(),
        value: z.object({}).passthrough().partial(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const resolved = await resolveAgentReference(
        input.agentId,
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      );
      const agentId = resolved.agentId;
      // General-access write guard: only `edit` permits collaborative updates.
      await assertCanEditResource({
        db: ctx.serverDB,
        resourceId: agentId,
        resourceType: 'agent',
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
      });

      let safeValue = input.value;
      // Model / execution-environment / topic-share policies govern every member.
      // Only the creator or workspace primary owner may write them; other
      // collaborators send a fully merged agencyConfig, so strip the protected
      // keys instead of comparing and later merging stale values over a newer
      // owner update.
      if (ctx.workspaceId) {
        const policyPatch = getAgentPermissionPolicyPatch(input.value);

        if (policyPatch) {
          const canUpdatePolicies =
            (await ctx.agentModel.existsOwnedById(agentId)) ||
            (await isWorkspacePrimaryOwner({
              db: ctx.serverDB,
              userId: ctx.userId,
              workspaceId: ctx.workspaceId,
            }));

          if (!canUpdatePolicies) safeValue = stripAgentPermissionPolicies(input.value);
        }

        // `pinned` is the team pin in a workspace and has its own owner/admin
        // gated route (`updateAgentPinned`); a config patch must not set it.
        // Applied last so no earlier rewrite of `safeValue` can restore it.
        if ('pinned' in safeValue) {
          const { pinned: _pinned, ...rest } = safeValue as Record<string, unknown>;
          safeValue = rest;
        }
      }

      // Collaborative edit lock: reject writes to a workspace agent another
      // member is actively editing. Inert until a client acquires the lock.
      if (ctx.workspaceId) {
        const blockedBy = await ctx.editLockService.getBlockingHolder('agent', agentId);
        if (blockedBy) {
          throw new TRPCError({
            cause: { data: { code: 'DocumentLocked' } },
            code: 'CONFLICT',
            message: 'Agent is being edited by another user',
          });
        }
      }

      // Use AgentService to update and return the updated agent data
      return ctx.agentService.updateAgentConfig(
        agentId,
        safeValue,
        input.replaceWorkingDirDeviceIds,
      );
    }),
});
