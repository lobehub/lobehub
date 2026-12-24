import { createHmac, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

import { DeviceModel } from '@/database/models/device';
import { WorkspaceMemberModel } from '@/database/models/workspaceMember';
import type { LobeChatDatabase } from '@/database/type';
import type { DeviceMcpInvocation } from '@/libs/mcp/catalog';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ProposalSchema } from '@/server/modules/AgentLoop/proto/action_pb';

import { grantFor } from '../actions';
import { lockAction } from '../actionState';
import { sameScope } from '../childPolicy';
import { putInteraction } from '../execution/interactions';
import { visitorAccess } from '../shareTools';
import { decode, fenced, reused, revoked, type Scope, sha256 } from '../state';
import { assertStillAuthorized, readCurrentPlanBundle, withLockedTurn } from '../transaction';
import { authorizeProjection } from '../views';
import { executeConnector, scopedRun } from './connector';
import { active } from './state';

const id = z.string().min(1).max(512);
export const deviceMcpInput = z
  .object({
    actionId: id,
    deviceId: id,
    dispatchId: id,
    expiresAtMs: z.number().int().positive().optional(),
    proof: z.string().regex(/^[a-f0-9]{64}$/),
    toolCallId: id,
    turnId: id,
  })
  .strict();

/** What the device gateway sends for a client that cannot redeem a call itself. */
export const gatewayMcpInput = deviceMcpInput
  .extend({ userId: id, workspaceId: id.optional() })
  .strict();

export const deviceMcpProof = (grant: string) =>
  createHmac('sha256', grant).update('lobehub.loop.v1.device-mcp').digest('hex');

/** Only the device that received the current grant may redeem this once.
 * The server checks membership, connector visibility and tool policy before
 * resolving credentials. No credentials are stored in the invocation ledger. */
export async function redeemDeviceMcp(
  db: LobeChatDatabase,
  config: LoopDeployment,
  actor: Scope,
  request: z.infer<typeof deviceMcpInput>,
) {
  const { actionId, deviceId, dispatchId, expiresAtMs, proof, toolCallId, turnId } = request;
  if (expiresAtMs && expiresAtMs <= Date.now()) fenced();
  const verify = async (consume: boolean) =>
    withLockedTurn(db, config, turnId, async (turn) => {
      // The device belongs to the creator, who may not control a visitor's run
      // but still executes the calls that the share allows.
      if (turn.state.agentShare) {
        if (!sameScope(turn.row, actor)) revoked();
        await assertStillAuthorized(turn);
      } else if ((await authorizeProjection(turn, actor, true)) !== 'owner') revoked();
      const action = await lockAction(turn, actionId);
      active(turn, action);
      if (
        action.executor !== 'device' ||
        action.dispatchId !== dispatchId ||
        !action.expiresAt ||
        action.expiresAt <= new Date()
      )
        fenced();
      const expected = Buffer.from(deviceMcpProof(grantFor(config, action)), 'hex');
      const supplied = Buffer.from(proof, 'hex');
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) revoked();
      const { plan, sources } = await readCurrentPlanBundle(turn);
      const proposal = decode(ProposalSchema, action.proposal);
      const tool = plan.tools.find((t) => t.name === proposal.call?.name);
      if (
        !plan.features.includes('mcp.device.v1') ||
        !proposal.call ||
        proposal.call.id !== toolCallId ||
        !tool ||
        tool.version !== proposal.definitionVersion ||
        tool.executor !== 'device' ||
        tool.scopes[0] !== 'mcp' ||
        tool.scopes[2] !== 'mcp.device.v1' ||
        tool.target !== deviceId ||
        proposal.target !== deviceId
      )
        revoked();
      const visitor = await visitorAccess(turn, tool, sources);
      if (!visitor.allowed) revoked();
      if (consume) {
        const grant = await putInteraction(
          turn.db,
          {
            actionId,
            deploymentId: turn.state.deploymentId,
            binding: sha256(dispatchId),
            kind: 'mcp',
            phase: 'closed',
            version: 1,
            round: 0,
            responseDigests: {},
            deadline: action.deadline,
          },
          'once',
        );
        if (!grant) reused();
      }
      return {
        tool,
        run: { ...scopedRun(turn), agentShareVisitor: visitor.context },
        args: proposal.call.argumentsJson,
        deadline: action.expiresAt.getTime(),
      };
    });
  const { tool, run, args, deadline } = await verify(true);
  let invocation: DeviceMcpInvocation | undefined;
  const result = await executeConnector(db, run, tool, args, {
    device: {
      deviceId,
      workspaceId: actor.workspaceId ?? undefined,
      resolve: (value) => {
        invocation = value;
      },
    },
    signal: AbortSignal.timeout(Math.max(1, Math.min(10000, deadline - Date.now()))),
  });
  if (!result.success || !invocation) revoked();
  await verify(false);
  return { invocation, identifier: tool.namespace };
}

/**
 * Redeems a call for a client that only knows the MCP request of the previous
 * engine. The gateway vouches for the connection the call goes to, so the
 * checks a client passes with its own login are made here.
 */
export async function redeemForGateway(
  db: LobeChatDatabase,
  config: LoopDeployment,
  { userId, workspaceId, ...request }: z.infer<typeof gatewayMcpInput>,
) {
  const devices = new DeviceModel(db, userId, workspaceId);
  const [device, member] = await Promise.all(
    workspaceId
      ? [
          devices.findWorkspaceDeviceById(request.deviceId),
          new WorkspaceMemberModel(db, userId).getMember(workspaceId, userId),
        ]
      : [devices.findPersonalByDeviceId(request.deviceId), true],
  );
  if (device?.userId !== userId || !member) revoked();
  const { identifier, invocation } = await redeemDeviceMcp(
    db,
    config,
    { userId, workspaceId },
    request,
  );
  const { apiName, arguments: args, params } = invocation;
  return { apiName, arguments: args, identifier, params };
}
