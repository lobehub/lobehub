import { TUNNEL_TOKEN_PARAM } from '@lobechat/device-gateway-client';
import { isHiddenBrainDevice, isManagedCloudDevice } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { managedDeviceProvider } from '@/business/server/managedDevice';
import { DeviceExecGrantModel, resolveExecCallerContext } from '@/database/models/deviceExecGrant';
import { router } from '@/libs/trpc/lambda';
import { signDeviceExecToken, signTunnelAccessToken } from '@/libs/trpc/utils/internalJwt';
import { goServesDevices } from '@/server/modules/GoAgentRuntime/configuration';
import { DeviceAccessResolver } from '@/server/services/deviceAccess/resolver';
import { deviceGateway } from '@/server/services/deviceGateway';
import {
  getManagedDeviceWakeRefusal,
  isDeviceUnreachableResult,
  MANAGED_DEVICE_WAKE_REFUSAL_MESSAGES,
  requestManagedDeviceWake,
} from '@/server/services/deviceGateway/managedDeviceWake';
import { deviceTunnels, TUNNEL_MAX_TTL_SECONDS } from '@/server/services/deviceGateway/tunnels';

import { relayGoTerminal } from './goTerminal';
import {
  assertDeviceExecAllowed,
  assertDeviceOperable,
  DeviceExecNeedsApproval,
  HIDDEN_BRAIN_OPERABLE_REFUSAL,
  operationIdOf,
} from './guards';
import { deviceProcedure } from './procedures';

/** Exposing a port is at least as sensitive as reading the filesystem. */
const assertTunnelDeviceWritable = (
  ctx: Parameters<typeof assertDeviceOperable>[0],
  deviceId: string,
) => assertDeviceOperable(ctx, deviceId, 'expose a port');

/**
 * Base64 characters accepted by one `writeTerminal` call. A keystroke is a
 * handful of bytes; this only bounds what a malicious caller can push through
 * in a single request.
 */
const MAX_TERMINAL_WRITE_CHARS = 65_536;

/** The client a terminal session lives on, as `createTerminalSession` answered. */
const terminalClientSchema = z.enum(['cli', 'desktop']).optional();

/**
 * The device is online but no connected client can host the shell (e.g. only
 * the desktop app while the CLI is needed). The gateway body carries
 * `NO_CAPABLE_CONNECTION`; `DEVICE_NO_CAPABLE_CLIENT` is the normalized code.
 */
const NO_CAPABLE_CLIENT = /NO_CAPABLE_CONNECTION|DEVICE_NO_CAPABLE_CLIENT/;

/**
 * Whether a terminal relay failed only because the device has no usable
 * connection right now — an expected state while a device is asleep or
 * reconnecting, not a server or gateway fault.
 */
const isTerminalDeviceUnreachable = (message: string) =>
  isDeviceUnreachableResult({ error: message, success: false }) || NO_CAPABLE_CLIENT.test(message);

/**
 * Relay a terminal call, surfacing the device's own reason. A device that is
 * offline — or a client without PTY support — answers with a message the user
 * needs to read; a bare 500 would make it look like a LobeHub bug.
 *
 * An unreachable device answers 412: an open panel keeps re-reading until the
 * device comes back, and a 5xx per read would flood the error-rate metrics
 * that are meant to catch real gateway faults. Those stay 500 (not 502: the
 * edge in front of the app replaces a 502 body, and the reason with it).
 */
const relayTerminal = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new TRPCError({
      code: isTerminalDeviceUnreachable(message) ? 'PRECONDITION_FAILED' : 'INTERNAL_SERVER_ERROR',
      message,
    });
  }
};

/** Append a freshly minted access token to a tunnel URL. */
const buildTunnelOpenUrl = async (
  url: string,
  ctx: { userId: string; workspaceId?: string },
): Promise<string> => {
  const token = await signTunnelAccessToken({
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
  });
  // A dedicated param, not `?token=`: apps behind a tunnel own that name
  // (Vite's HMR socket authenticates with it).
  return `${url}?${TUNNEL_TOKEN_PARAM}=${encodeURIComponent(token)}`;
};

export const operateRouter = router({
  /** Open a link to `port` on a device. */
  createTunnel: deviceProcedure
    .input(
      z.object({
        deviceId: z.string(),
        port: z.number().int().min(1).max(65_535),
        ttlSeconds: z.number().int().positive().max(TUNNEL_MAX_TTL_SECONDS).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertTunnelDeviceWritable(ctx, input.deviceId);

      const link = await deviceTunnels.create({
        deviceId: input.deviceId,
        port: input.port,
        ttlSeconds: input.ttlSeconds,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      if (!link) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Device gateway is not configured on this deployment.',
        });
      }

      return { ...link, openUrl: await buildTunnelOpenUrl(link.url, ctx) };
    }),
  /**
   * Ports the device is listening on, so the UI can offer "5173 · vite" to
   * expose in one click. Gated like creating a tunnel: seeing which ports are
   * open is only useful to someone allowed to expose them. `null` means the
   * device couldn't answer (offline, or a client that predates detection).
   */
  listListeningPorts: deviceProcedure
    .input(
      z.object({
        cwd: z.string().optional(),
        deviceId: z.string(),
        topicId: z.string().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      await assertTunnelDeviceWritable(ctx, input.deviceId);
      const result = await deviceGateway.listListeningPorts({
        cwd: input.cwd,
        deviceId: input.deviceId,
        topicId: input.topicId,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      return result ?? null;
    }),

  // ─── Remote app update ───
  //
  // Update the desktop app on a device from anywhere: check (a found update
  // downloads on its own), poll progress, then restart into it. Restarting
  // interrupts whatever the machine is running, so every step is gated like
  // exposing a port.
  getAppUpdateState: deviceProcedure
    .input(z.object({ deviceId: z.string() }))
    .query(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, 'update the app');
      return deviceGateway.getAppUpdateState({
        deviceId: input.deviceId,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
    }),
  checkAppUpdate: deviceProcedure
    .input(z.object({ deviceId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, 'update the app');
      return deviceGateway.checkAppUpdate({
        deviceId: input.deviceId,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
    }),
  installAppUpdate: deviceProcedure
    .input(z.object({ deviceId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, 'update the app');
      return deviceGateway.installAppUpdate({
        deviceId: input.deviceId,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
    }),
  restartApp: deviceProcedure
    .input(z.object({ deviceId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, 'restart the app');
      return deviceGateway.restartApp({
        deviceId: input.deviceId,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
    }),

  // ─── Interactive terminal ───
  //
  // A terminal hands the caller a shell on the device, so it is gated exactly
  // like exposing a port. The check runs on the polling reads too, not just on
  // create — otherwise a session would outlive the permission that opened it.
  createTerminalSession: deviceProcedure
    .input(
      z.object({
        cols: z.number().int().min(1).max(1000),
        cwd: z.string().optional(),
        deviceId: z.string(),
        rows: z.number().int().min(1).max(1000),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const checked = await assertDeviceOperable(ctx, input.deviceId, 'open a terminal');
      if (goServesDevices()) return relayGoTerminal(ctx, checked, 'createTerminalSession', input);
      return relayTerminal(() =>
        deviceGateway.createTerminalSession({
          cols: input.cols,
          cwd: input.cwd,
          deviceId: input.deviceId,
          rows: input.rows,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        }),
      );
    }),
  writeTerminal: deviceProcedure
    .input(
      z.object({
        client: terminalClientSchema,
        /** Base64 keystrokes. */
        data: z.string().max(MAX_TERMINAL_WRITE_CHARS),
        deviceId: z.string(),
        id: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const checked = await assertDeviceOperable(ctx, input.deviceId, 'use a terminal');
      if (goServesDevices()) return relayGoTerminal(ctx, checked, 'writeTerminal', input);
      return relayTerminal(() =>
        deviceGateway.writeTerminal({
          client: input.client,
          data: input.data,
          deviceId: input.deviceId,
          id: input.id,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        }),
      );
    }),
  readTerminal: deviceProcedure
    .input(
      z.object({
        client: terminalClientSchema,
        cursor: z.number().int().min(0),
        deviceId: z.string(),
        id: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const checked = await assertDeviceOperable(ctx, input.deviceId, 'use a terminal');
      if (goServesDevices()) return relayGoTerminal(ctx, checked, 'readTerminal', input);
      return relayTerminal(() =>
        deviceGateway.readTerminal({
          client: input.client,
          cursor: input.cursor,
          deviceId: input.deviceId,
          id: input.id,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        }),
      );
    }),
  resizeTerminal: deviceProcedure
    .input(
      z.object({
        client: terminalClientSchema,
        cols: z.number().int().min(1).max(1000),
        deviceId: z.string(),
        id: z.string(),
        rows: z.number().int().min(1).max(1000),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const checked = await assertDeviceOperable(ctx, input.deviceId, 'use a terminal');
      if (goServesDevices()) return relayGoTerminal(ctx, checked, 'resizeTerminal', input);
      return relayTerminal(() =>
        deviceGateway.resizeTerminal({
          client: input.client,
          cols: input.cols,
          deviceId: input.deviceId,
          id: input.id,
          rows: input.rows,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        }),
      );
    }),
  closeTerminal: deviceProcedure
    .input(
      z.object({
        client: terminalClientSchema,
        deviceId: z.string(),
        id: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const checked = await assertDeviceOperable(ctx, input.deviceId, 'use a terminal');
      if (goServesDevices()) return relayGoTerminal(ctx, checked, 'closeTerminal', input);
      return relayTerminal(() =>
        deviceGateway.closeTerminal({
          client: input.client,
          deviceId: input.deviceId,
          id: input.id,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        }),
      );
    }),
  getCliUpdateState: deviceProcedure
    .input(z.object({ deviceId: z.string() }).strict())
    .query(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, 'maintain the CLI');
      return deviceGateway.getCliUpdateState({
        deviceId: input.deviceId,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
    }),
  checkCliUpdate: deviceProcedure
    .input(z.object({ deviceId: z.string() }).strict())
    .mutation(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, 'maintain the CLI');
      return deviceGateway.checkCliUpdate({
        deviceId: input.deviceId,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
    }),
  restartCli: deviceProcedure
    .input(
      z
        .object({ deviceId: z.string(), requestId: z.string().uuid(), update: z.boolean() })
        .strict(),
    )
    .mutation(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, 'maintain the CLI');
      return deviceGateway.restartCli({
        ...input,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
    }),
  /** Live tunnel links the caller can reach, newest first. */
  listTunnels: deviceProcedure
    .input(z.object({ deviceId: z.string().optional() }).optional())
    .query(async ({ ctx, input }) =>
      deviceTunnels.list({
        deviceId: input?.deviceId,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      }),
    ),
  /**
   * Mint the one-shot token that opens an existing link. Tokens are minted per
   * click rather than stored with the link: the gateway swaps the token for a
   * session cookie on first use, so the URL in hand stays clean.
   */
  openTunnel: deviceProcedure
    .input(z.object({ slug: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const links = await deviceTunnels.list({ userId: ctx.userId, workspaceId: ctx.workspaceId });
      const link = links.find((candidate) => candidate.slug === input.slug);
      if (!link) throw new TRPCError({ code: 'NOT_FOUND', message: 'Tunnel not found.' });

      return { openUrl: await buildTunnelOpenUrl(link.url, ctx), url: link.url };
    }),
  /** Revoke a link. Its session cookies stop resolving immediately. */
  revokeTunnel: deviceProcedure
    .input(z.object({ slug: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const outcome = await deviceTunnels.revoke({
        slug: input.slug,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      if (outcome === 'forbidden') {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'This tunnel belongs to someone else.' });
      }
      if (outcome === 'not-found') {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Tunnel not found.' });
      }
      return { success: true };
    }),
  /**
   * Forward human presence on a conversation or file surface to the device's
   * activity reporter so a managed cloud machine does not suspend mid-review or
   * mid-edit. Best-effort: answers `{ active: false }` once the device sleeps.
   */
  touchDeviceActivity: deviceProcedure
    .input(z.object({ deviceId: z.string().min(1).max(64) }))
    .mutation(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, 'use this device');
      const active = await deviceGateway.touchDeviceActivity({
        deviceId: input.deviceId,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      return { active, success: true };
    }),
  /**
   * Mint the short-lived, single-device ticket `lh device exec` presents to the
   * device gateway's `POST /api/exec/open`.
   *
   * - Workspace context: gates the target device in `ctx.workspaceId` (private
   *   devices only for their assigned/enrolling user; public devices for
   *   members with an active exec grant, never viewers).
   * - Personal context (no `ctx.workspaceId`): mints a personal single-device
   *   `device-exec` token for the caller's own device, or resolves a
   *   cross-workspace direct exec when the caller is STILL an active member of
   *   the owning workspace AND holds valid per-device exec rights.
   */
  mintDeviceExecToken: deviceProcedure
    .input(z.object({ deviceId: z.string().min(1).max(64) }))
    .mutation(async ({ ctx, input }) => {
      if (!ctx.workspaceId) {
        const personal = await ctx.deviceModel.findPersonalByDeviceId?.(input.deviceId);
        if (personal) {
          if (isHiddenBrainDevice(personal)) {
            throw new TRPCError({ code: 'FORBIDDEN', message: HIDDEN_BRAIN_OPERABLE_REFUSAL });
          }
          const { expiresAt, token } = await signDeviceExecToken({
            deviceId: input.deviceId,
            userId: ctx.userId,
          });
          return {
            deviceId: input.deviceId,
            expiresAt,
            token,
            workspaceId: undefined as string | undefined,
          };
        }

        if (typeof ctx.serverDB?.select === 'function') {
          const operationId = await operationIdOf(ctx);
          const callerContext = await resolveExecCallerContext(ctx.serverDB, {
            operationId,
            userId: ctx.userId,
          });
          const decision = await new DeviceAccessResolver().resolveDirectExecDevice({
            agentId: callerContext.agentId,
            channelId: callerContext.channelId,
            consumeExecGrant: true,
            db: ctx.serverDB,
            operationId: callerContext.operationId,
            rawDeviceId: input.deviceId,
            userId: ctx.userId,
          });
          if (decision.allowed) {
            if (
              decision.resolvedWorkspaceId &&
              isManagedCloudDevice(decision.device) &&
              managedDeviceProvider?.assertMemberAccess
            ) {
              try {
                await managedDeviceProvider.assertMemberAccess(
                  { userId: ctx.userId, workspaceId: decision.resolvedWorkspaceId },
                  input.deviceId,
                );
              } catch (error) {
                if (error instanceof TRPCError) throw error;
                throw new TRPCError({
                  cause: error,
                  code: 'FORBIDDEN',
                  message: error instanceof Error ? error.message : 'Cloud device access denied.',
                });
              }
            }
            if (
              decision.matchedExecGrantId &&
              !decision.singleUseExecGrant &&
              decision.resolvedWorkspaceId
            ) {
              await new DeviceExecGrantModel(ctx.serverDB, decision.resolvedWorkspaceId).touch(
                decision.matchedExecGrantId,
              );
            }
            const { expiresAt, token } = await signDeviceExecToken({
              deviceId: input.deviceId,
              singleUse: decision.singleUseExecGrant,
              userId: ctx.userId,
              workspaceId: decision.resolvedWorkspaceId,
            });
            return {
              deviceId: input.deviceId,
              expiresAt,
              token,
              workspaceId: decision.resolvedWorkspaceId,
            };
          }
          if (decision.code === 'EXEC_GRANT_REQUIRED') {
            throw new DeviceExecNeedsApproval();
          }
          if (decision.code === 'HIDDEN_BRAIN') {
            throw new TRPCError({ code: 'FORBIDDEN', message: HIDDEN_BRAIN_OPERABLE_REFUSAL });
          }
          if (decision.code === 'FORBIDDEN' || decision.code === 'DIRECTORY_NOT_ALLOWED') {
            throw new TRPCError({ code: 'FORBIDDEN', message: decision.reason });
          }
        }

        throw new TRPCError({ code: 'NOT_FOUND', message: 'Device not found.' });
      }
      await assertDeviceOperable(ctx, input.deviceId, 'run a command');
      const { grantId, singleUse } = await assertDeviceExecAllowed(ctx, input.deviceId, {
        consume: true,
      });
      if (grantId && !singleUse) {
        await new DeviceExecGrantModel(ctx.serverDB, ctx.workspaceId).touch(grantId);
      }

      const { expiresAt, token } = await signDeviceExecToken({
        deviceId: input.deviceId,
        singleUse,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      return { deviceId: input.deviceId, expiresAt, token, workspaceId: ctx.workspaceId };
    }),
  /**
   * Ask a managed cloud device to start, for the device picker's wake
   * control. Resolves when the provider accepts the request, not when the
   * device is online: the caller watches the device list for that. Not gated
   * on the create-time feature flag, so existing devices stay usable.
   */
  wakeManagedDevice: deviceProcedure
    .input(z.object({ deviceId: z.string().min(1).max(64) }))
    .mutation(async ({ ctx, input }) => {
      await assertDeviceOperable(ctx, input.deviceId, 'wake the device');

      let outcome: Awaited<ReturnType<typeof requestManagedDeviceWake>>;
      try {
        outcome = await requestManagedDeviceWake(
          { db: ctx.serverDB, userId: ctx.userId, workspaceId: ctx.workspaceId },
          input.deviceId,
        );
      } catch (error) {
        // A refusal the user can act on (no running slot, no device time) gets its own code.
        const refusal = getManagedDeviceWakeRefusal(error);
        if (refusal) {
          throw new TRPCError({
            cause: error,
            code: 'FORBIDDEN',
            message: MANAGED_DEVICE_WAKE_REFUSAL_MESSAGES[refusal],
          });
        }
        console.warn('[device] Managed device wake failed', {
          deviceId: input.deviceId,
          error: error instanceof Error ? error.message : String(error),
        });
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Could not wake the device.',
        });
      }
      if (outcome === 'not-managed') {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Managed cloud device not found.' });
      }
      return { success: true };
    }),
});
