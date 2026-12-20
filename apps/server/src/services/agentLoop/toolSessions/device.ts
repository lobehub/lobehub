import { createHmac, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

import { agentLoopToolSessions as sessions } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { DeviceMcpInvocation } from '@/libs/mcp/catalog';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ProposalSchema } from '@/server/modules/AgentLoop/proto/action_pb';

import { grantFor } from '../actions';
import { lockAction } from '../actionState';
import { decode, fenced, reused, revoked, type Scope, sha256 } from '../state';
import { readCurrentPlan, withLockedTurn } from '../transaction';
import { authorizeProjection } from '../views';
import { executeConnector, scopedRun } from './connector';
import { active } from './state';

const id = z.string().min(1).max(512);
export const deviceMcpInput = z
  .object({
    actionId: id,
    deviceId: id,
    dispatchId: id,
    proof: z.string().regex(/^[a-f0-9]{64}$/),
    toolCallId: id,
    turnId: id,
  })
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
  const { actionId, deviceId, dispatchId, proof, toolCallId, turnId } = request;
  const verify = async (consume: boolean) =>
    withLockedTurn(db, config, turnId, async (turn) => {
      if ((await authorizeProjection(turn, actor, true)) !== 'owner' || turn.state.agentShare)
        revoked();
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
      const plan = await readCurrentPlan(turn);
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
      if (consume) {
        const [grant] = await turn.db
          .insert(sessions)
          .values({
            actionId,
            deploymentId: turn.state.deploymentId,
            binding: sha256(dispatchId),
            kind: 'mcp',
            phase: 'closed',
            version: 1,
            round: 0,
            responseDigests: {},
            deadline: action.deadline,
          })
          .onConflictDoNothing()
          .returning({ id: sessions.actionId });
        if (!grant) reused();
      }
      return {
        tool,
        run: scopedRun(turn),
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
  return invocation;
}
