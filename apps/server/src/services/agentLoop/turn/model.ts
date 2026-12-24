import { SignalStatus } from '@lobechat/proto/loop/signal';
import { TRPCError } from '@trpc/server';

import {
  type LoopDeployment,
  requireLoopDeployment,
} from '@/server/modules/AgentLoop/configuration';
import { resolveProviderResponseApiMode } from '@/server/modules/ModelRuntime';

import { rethrowLoopAdmissionError } from '../admissionError';
import { isEnded } from '../host/operation';
import { openAsk, restoreSource, updateAsk } from '../start/ask';
import { buildRunState, collectContext } from '../start/collect';
import { acceptedTurn } from '../start/launch';
import { modelMaterials } from '../start/materials';
import { mainModel, routeOf } from '../start/request';
import { requireServerProvider } from '../start/serverProvider';
import { openOwnTurn, type TurnCaller } from './access';
import { conflictOf } from './client';
import type { TurnServices } from './services';

const conflict = (message: string) => new TRPCError({ code: 'CONFLICT', message });

/** What earlier requests added stays with the engine, and does not depend on the model. */
const nothingAdded = async () => ({ snapshots: {}, storeFailed: false });

/**
 * Lets the turn go on with another model from its next request. What depends on
 * the model is worked out as if the turn had started with it. Everything else
 * stays, because the turn has changed it since.
 */
export async function switchModel(
  { db, signal }: Pick<TurnServices, 'db' | 'signal'>,
  caller: TurnCaller,
  turnId: string,
  { commandId, model, provider }: { commandId: string; model: string; provider: string },
  deployment: LoopDeployment = requireLoopDeployment(),
) {
  const operation = await openOwnTurn(db, turnId, caller);
  const ask = acceptedTurn(operation)?.ask;
  if (isEnded(operation) || !ask) throw conflict('The turn has ended');
  const asked = await openAsk(deployment, turnId, ask);
  const source = await restoreSource(db, operation, asked);
  const owner = { db, userId: operation.userId, workspaceId: operation.workspaceId ?? undefined };
  await requireServerProvider(owner, provider, source.params.shareGate).catch(
    rethrowLoopAdmissionError,
  );
  const state = await buildRunState({ ...source, turn: { ...source.turn, model, provider } });
  const run = await collectContext(source.deps, state, nothingAdded);
  const [apiMode, route] = await Promise.all([
    resolveProviderResponseApiMode(db, owner.userId, provider, owner.workspaceId),
    routeOf(db, state, mainModel(run)),
  ]);
  const answer = await signal({
    actorId: caller.userId,
    kind: {
      case: 'switchModel',
      value: {
        definitionsJson: JSON.stringify(state.operationToolSet?.tools ?? []),
        materialsPatchJson: JSON.stringify({
          model: modelMaterials(run),
          payload: { apiMode, toolChoice: state.toolChoice },
        }),
        route,
      },
    },
    signalId: `switch:${commandId}`,
    turnId,
  });
  // Credentials are sealed anew, so the same command never looks the same twice.
  const isRepeated = answer?.status === SignalStatus.CONFLICT && conflictOf(answer) === 'signal';
  if (
    !answer ||
    (!isRepeated &&
      answer.status !== SignalStatus.ACCEPTED &&
      answer.status !== SignalStatus.DUPLICATE)
  )
    throw conflict('The turn cannot change its model now');
  // A decision has the turn worked out again, which must not bring the old model
  // back. Neither must a command that arrives again after a later one.
  const seq = Number(answer.acceptedSeq);
  await updateAsk(db, deployment, turnId, (ask) =>
    seq > (ask.chosen?.seq ?? 0) ? { ...ask, chosen: { model, provider, seq } } : ask,
  );
}
