import {
  EXTERNAL_AGENT_CONFIGS,
  EXTERNAL_AGENT_TYPES,
  type ExternalAgentListing,
  getHeterogeneousAgentRemoteInstall,
  getHeterogeneousAgentUpdate,
  type HeterogeneousAgentScanMap,
} from '@lobechat/heterogeneous-agents';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { resolveDeviceClaudeCodeQuota } from '@/business/server/deviceClaudeCodeQuota';
import { DeviceExecGrantModel } from '@/database/models/deviceExecGrant';
import { router } from '@/libs/trpc/lambda';
import { agentCliRelease } from '@/server/services/agentCliRelease';
import { deviceGateway } from '@/server/services/deviceGateway';

import { assertDeviceExecAllowed, assertDeviceOperable, isDeviceExecAllowed } from './guards';
import { deviceProcedure } from './procedures';

// Derive the zod enums from the canonical config so new external agents are
// automatically covered without touching this file.
const externalAgentPresetEnum = z.enum(
  EXTERNAL_AGENT_CONFIGS.map((c) => c.type) as [
    (typeof EXTERNAL_AGENT_CONFIGS)[number]['type'],
    ...(typeof EXTERNAL_AGENT_CONFIGS)[number]['type'][],
  ],
);
const externalAgentTypeEnum = z.enum(EXTERNAL_AGENT_TYPES);

// A cold WSL discovery can take 15 seconds to list distros and another
// 30 seconds to probe them before validating binaries and reading profiles.
const AGENT_PROBE_TIMEOUT_MS = 60_000;

/**
 * Every route here makes the device spawn agent CLIs (probes, model catalogs,
 * quota samplers), some with a caller-supplied command and env, so a shared
 * device is gated like a terminal rather than by visibility alone.
 */
const AGENT_PROBE_ACTION = 'run agent probes';

const agentCliInput = z.object({ agentType: z.string(), deviceId: z.string() }).strict();

export const agentsRouter = router({
  /**
   * Probe whether a built-in external agent (openclaw / hermes) is available
   * on the given device. Dispatches a `checkPlatformCapability` tool call to
   * the device via the gateway and waits for the local probe to respond.
   */
  checkCapability: deviceProcedure
    .input(
      z.object({
        deviceId: z.string(),
        platform: externalAgentPresetEnum,
        scope: z.enum(['personal', 'workspace']).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      // The personal scope probes the caller's own device, outside the workspace.
      if (input.scope !== 'personal')
        await assertDeviceOperable(ctx, input.deviceId, AGENT_PROBE_ACTION);
      const result = await deviceGateway.executeToolCall(
        {
          deviceId: input.deviceId,
          userId: ctx.userId,
          workspaceId: input.scope === 'personal' ? undefined : ctx.workspaceId,
        },
        {
          apiName: 'checkPlatformCapability',
          arguments: JSON.stringify({ platform: input.platform }),
          identifier: 'local',
        },
        AGENT_PROBE_TIMEOUT_MS,
      );

      if (!result.success) {
        return { available: false, reason: result.error ?? 'Device tool call failed' };
      }

      try {
        return JSON.parse(result.content) as {
          available: boolean;
          reason?: string;
          version?: string;
        };
      } catch {
        return { available: false, reason: 'Invalid response from device' };
      }
    }),
  /**
   * Newest release of an agent CLI, so a device card can tell its CLI is
   * behind. Not device-scoped: one registry read serves every device. `null`
   * when the agent offers no update or the release cannot be read.
   */
  getAgentCliLatestVersion: deviceProcedure
    .input(z.object({ agentType: z.string() }))
    .query(async ({ input }): Promise<{ latestVersion: string | null }> => {
      const update = getHeterogeneousAgentUpdate(input.agentType);
      return {
        latestVersion: update ? await agentCliRelease.getLatestVersion(update.npmPackage) : null,
      };
    }),
  /**
   * Install an agent CLI on a device that lacks it, with the installer built
   * into the device's own client: the call names an agent type, never a
   * command. The device runs it in the background and returns the job; poll
   * `getAgentCliJob` until it ends. Only offered when the device's scan marks
   * the CLI `installable`, which clients that predate these RPCs never do.
   *
   * An installer is a script run with the machine's own privileges, so a
   * workspace device asks for the same right as `mintDeviceExecToken`.
   */
  startAgentCliInstall: deviceProcedure.input(agentCliInput).mutation(async ({ ctx, input }) => {
    await assertDeviceOperable(ctx, input.deviceId, 'install an agent CLI');
    if (!getHeterogeneousAgentRemoteInstall(input.agentType)) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `${input.agentType} cannot be installed remotely.`,
      });
    }
    const { grantId, singleUse } = await assertDeviceExecAllowed(ctx, input.deviceId, {
      consume: true,
    });
    if (grantId && !singleUse && ctx.workspaceId) {
      await new DeviceExecGrantModel(ctx.serverDB, ctx.workspaceId).touch(grantId);
    }
    return deviceGateway.startAgentCliJob({
      action: 'install',
      deviceId: input.deviceId,
      type: input.agentType,
      userId: ctx.userId,
      workspaceId: ctx.workspaceId,
    });
  }),
  /**
   * Update an agent CLI on a device with the CLI's own updater, as a background
   * job like `startAgentCliInstall`. Only offered when the device's scan marks
   * the CLI `updatable`.
   */
  startAgentCliUpdate: deviceProcedure.input(agentCliInput).mutation(async ({ ctx, input }) => {
    await assertDeviceOperable(ctx, input.deviceId, 'update an agent CLI');
    if (!getHeterogeneousAgentUpdate(input.agentType)?.selfUpdateArgs) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `${input.agentType} cannot be updated remotely.`,
      });
    }
    return deviceGateway.startAgentCliJob({
      action: 'update',
      deviceId: input.deviceId,
      type: input.agentType,
      userId: ctx.userId,
      workspaceId: ctx.workspaceId,
    });
  }),
  /**
   * The latest agent CLI install or update on a device (`job` is `null` before
   * the first one), and whether the caller may start an install there.
   */
  getAgentCliJob: deviceProcedure.input(agentCliInput).query(async ({ ctx, input }) => {
    await assertDeviceOperable(ctx, input.deviceId, 'read an agent CLI job');
    const [canInstall, result] = await Promise.all([
      isDeviceExecAllowed(ctx, input.deviceId),
      deviceGateway.getAgentCliJob({
        deviceId: input.deviceId,
        type: input.agentType,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      }),
    ]);
    return { ...result, canInstall };
  }),
  /**
   * Scan the given device for every known heterogeneous agent type in one
   * pass. Dispatches a `scanHeterogeneousAgents` tool call to the device via
   * the gateway; the device probes each binary and returns an availability
   * map. On gateway failure (offline device, older client without the tool)
   * returns an empty map plus the error so the client can distinguish
   * "nothing installed" from "scan failed".
   */
  scanAgents: deviceProcedure.input(z.object({ deviceId: z.string() })).query(
    async ({
      ctx,
      input,
    }): Promise<{
      agents: HeterogeneousAgentScanMap;
      error?: string;
      /** External agents registered on the device; absent from older device clients. */
      externalAgents: ExternalAgentListing[];
    }> => {
      await assertDeviceOperable(ctx, input.deviceId, AGENT_PROBE_ACTION);
      const result = await deviceGateway.executeToolCall(
        { deviceId: input.deviceId, userId: ctx.userId, workspaceId: ctx.workspaceId },
        {
          apiName: 'scanHeterogeneousAgents',
          arguments: JSON.stringify({}),
          identifier: 'local',
        },
        AGENT_PROBE_TIMEOUT_MS,
      );

      if (!result.success) {
        return { agents: {}, error: result.error ?? 'Device tool call failed', externalAgents: [] };
      }

      try {
        const parsed = JSON.parse(result.content) as {
          agents?: HeterogeneousAgentScanMap;
          externalAgents?: ExternalAgentListing[];
        };
        return { agents: parsed.agents ?? {}, externalAgents: parsed.externalAgents ?? [] };
      } catch {
        return { agents: {}, error: 'Invalid response from device', externalAgents: [] };
      }
    },
  ),
  getAntigravityQuota: deviceProcedure
    .input(
      z.object({
        command: z.string().optional(),
        deviceId: z.string(),
        env: z.record(z.string(), z.string()).optional(),
        force: z.boolean().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, AGENT_PROBE_ACTION);
      return (
        (await deviceGateway.antigravityQuota({
          ...input,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        })) ?? null
      );
    }),
  /**
   * Claude Code subscription quota sampled by the device with its own local
   * credentials, so web clients can show live quota for a bound-device run.
   * `null` when the device is offline or its client predates this RPC.
   */
  getClaudeCodeQuota: deviceProcedure
    .input(
      z.object({
        deviceId: z.string(),
        env: z.record(z.string(), z.string()).optional(),
        force: z.boolean().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      // A deployment whose device runs on a server-held credential answers itself.
      const managed = await resolveDeviceClaudeCodeQuota({
        deviceId: input.deviceId,
        force: input.force,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      if (managed) return managed;

      await assertDeviceOperable(ctx, input.deviceId, AGENT_PROBE_ACTION);
      const result = await deviceGateway.claudeCodeQuota({
        deviceId: input.deviceId,
        env: input.env,
        force: input.force,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      return result ?? null;
    }),
  /** Query a heterogeneous CLI's model catalog on the device that will execute the agent. */
  listHeterogeneousAgentModels: deviceProcedure
    .input(
      z.object({
        args: z.array(z.string()).optional(),
        command: z.string().optional(),
        cwd: z.string().optional(),
        deviceId: z.string(),
        env: z.record(z.string(), z.string()).optional(),
        type: z.enum([
          'antigravity',
          'codebuddy',
          'codex',
          'copilot',
          'cursor',
          'deepseek-harness',
          'droid',
          'devin',
          'grok-build',
          'kimi-code',
          'opencode',
          'pi',
          'qoder',
          'trae',
        ]),
      }),
    )
    .query(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, AGENT_PROBE_ACTION);
      return deviceGateway.listHeterogeneousAgentModels({
        args: input.args,
        command: input.command,
        cwd: input.cwd,
        deviceId: input.deviceId,
        env: input.env,
        type: input.type,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
    }),
  /**
   * Fetch an external agent's profile (title, description, avatar) from the
   * device it is installed or registered on. Used to pre-fill the creation modal.
   * `agentId` picks the OpenClaw agent, or names a registered agent.
   * Returns an empty object on failure or when the agent has no profile.
   */
  getAgentProfile: deviceProcedure
    .input(
      z.object({
        agentId: z.string().optional(),
        deviceId: z.string(),
        platform: externalAgentTypeEnum,
      }),
    )
    .query(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, AGENT_PROBE_ACTION);
      const result = await deviceGateway.executeToolCall(
        { deviceId: input.deviceId, userId: ctx.userId, workspaceId: ctx.workspaceId },
        {
          apiName: 'getAgentProfile',
          arguments: JSON.stringify({ agentId: input.agentId, platform: input.platform }),
          identifier: 'local',
        },
        AGENT_PROBE_TIMEOUT_MS,
      );

      if (!result.success) return {};

      try {
        return JSON.parse(result.content) as {
          avatar?: string;
          description?: string;
          title?: string;
        };
      } catch {
        return {};
      }
    }),
});
