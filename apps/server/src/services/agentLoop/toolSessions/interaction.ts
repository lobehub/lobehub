import { setTimeout as wait } from 'node:timers/promises';

import { specTypeSchemas } from '@modelcontextprotocol/client';
import { and, eq, gt } from 'drizzle-orm';

import {
  changeInteraction,
  interactions as sessions,
} from '@/database/models/agentTurn/interactions';
import { actionKey } from '@/database/models/agentTurn/toolRequests';
import type { LobeChatDatabase } from '@/database/type';
import type { McpContinuation, McpInteraction } from '@/libs/mcp/continuation';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { lockAction } from '../actionState';
import { change } from '../controlReceipt';
import { fenced, invalid } from '../state';
import { assertStillAuthorized, controlledTurn, withLockedTurn } from '../transaction';
import { open } from './privateState';
import { active, lockSession, putPause } from './state';

export function interactionFor(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  actionId: string,
  resume?: McpContinuation,
  expectedVersion?: number,
): McpInteraction {
  let round = resume?.checkpoint?.round ?? 0;
  let version = expectedVersion;
  const suspend: McpInteraction['suspend'] = async (pause) => {
    version = await controlledTurn(
      db,
      deployment,
      turnId,
      change('pause', actionId + '/' + (version ?? 0), version, pause),
      async (turn) => putPause(turn, await lockAction(turn, actionId), pause, version),
    );
  };
  return {
    resume,
    suspend,
    requestLegacy: async (binding, params, signal) => {
      // A legacy peer has an outstanding reverse request on this one transport.
      // Only its process can consume the reply. No replacement may replay the tool.
      if (++round > 10) invalid();
      const key = 'legacy_' + round;
      await suspend({
        binding,
        legacySession: true,
        checkpoint: {
          round,
          inputRequired: {
            resultType: 'input_required',
            inputRequests: { [key]: { method: 'elicitation/create', params } },
          },
        },
      });
      while (true) {
        await wait(750, undefined, { signal });
        const [pending] = await db
          .select({ phase: sessions.phase, version: sessions.version })
          .from(sessions)
          .where(
            and(
              eq(sessions.key, actionKey(actionId)),
              eq(sessions.deploymentId, deployment.LOOP_DEPLOYMENT_ID),
              gt(sessions.deadline, new Date()),
            ),
          );
        if (!pending || pending.phase === 'closed') fenced();
        if (pending.phase === 'input' && pending.version === version) continue;
        if (pending.phase !== 'queued' || pending.version !== version! + 1) fenced();
        return withLockedTurn(db, deployment, turnId, async (turn) => {
          const action = await lockAction(turn, actionId);
          active(turn, action);
          await assertStillAuthorized(turn);
          const current = await lockSession(turn, actionId);
          if (!current || current.phase !== 'queued' || current.version !== pending.version)
            fenced();
          const saved = await open<McpContinuation>(
            turn.state.deploymentId,
            actionId,
            current.version,
            current.checkpoint,
          );
          const response = saved.continuation?.inputResponses[key];
          if (!saved.legacySession || !response || !('action' in response)) fenced();
          await changeInteraction(turn.db, actionId, {
            phase: 'executing',
            checkpoint: null,
            updatedAt: new Date(),
          });
          version = current.version;
          const parsed = await specTypeSchemas.ElicitResult['~standard'].validate(response);
          if (!('value' in parsed)) fenced();
          return parsed.value;
        });
      }
    },
  };
}
