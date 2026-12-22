import { create } from '@bufbuild/protobuf';
import { expect } from 'vitest';

import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ClaimRequestSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { SaveProgressRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import { type RunRecord } from '@/server/modules/AgentLoop/proto/loop_pb';
import type { Plan } from '@/server/modules/AgentLoop/proto/plan_pb';

import { claim, makeReceipt, record, verifyGrant } from './actions';
import { lockAction } from './actionState';
import { saveProgress } from './progress';
import { empty, type probe } from './sqlProbe.testHelper';
import { sha256 } from './state';
import { decide, deliverDecision } from './successor';
import { withLockedTurn } from './transaction';
import type { TurnStore } from './turnStore';

export const actionPhases = () => ({
  policy: empty(),
  register: empty(),
  approve: empty(),
  claim: empty(),
  receipt: empty(),
  sync: empty(),
});

type Profile = Pick<Awaited<ReturnType<typeof probe>>, 'db' | 'measure'> & {
  store: TurnStore;
  deployment: LoopDeployment;
  userId: string;
  turnId: string;
  epoch: bigint;
  historyRev: bigint;
  versions: Plan['versions'];
  call: { id: string; name: string; argumentsJson: string };
  iterationNo: number;
  run: RunRecord;
  approval: boolean;
  lastApplied: bigint;
  phases: ReturnType<typeof actionPhases>;
};

// One browser call per non-terminal model response. Exercise the persisted
// review, claim, receipt and resumed command stream without provider I/O.
export async function runBrowserAction(input: Profile) {
  const {
    db,
    measure,
    store,
    deployment,
    userId,
    turnId,
    epoch,
    historyRev,
    versions,
    call,
    iterationNo,
    approval,
    lastApplied,
    phases,
  } = input;
  const actionId = turnId + '-action-' + iterationNo,
    dispatchId = actionId + '-dispatch';
  const argsDigest = Buffer.from(sha256(call.argumentsJson), 'hex');
  const registration = create(SaveProgressRequestSchema, {
    run: input.run,
    historyRev,
    turnId,
    epoch,
    registrationId: 'reg-' + iterationNo,
    versions,
    proposals: [
      {
        actionId,
        attemptId: input.run.attemptId,
        dispatchId,
        originTurn: turnId,
        ownerTurn: turnId,
        target: 'reader',
        iterationNo,
        deadlineMs: BigInt(Date.now() + 120000),
        definitionVersion: 1n,
        argsDigest,
        call,
      },
    ],
  });
  const registered = await measure(phases.register, () =>
    saveProgress(db, deployment, registration),
  );
  expect(registered.actions[0].status).toBe(approval ? 'pending' : 'approved');
  if (approval)
    await measure(phases.approve, async () => {
      const decision = await withLockedTurn(db, deployment, turnId, (turn) =>
        decide(
          turn,
          actionId,
          { version: 1, commandId: 'approve-' + actionId, decision: 'approve' },
          userId,
        ),
      );
      await deliverDecision(db, deployment, decision.eventId!);
    });
  const request = create(ClaimRequestSchema, {
    turnId,
    epoch,
    claimId: 'claim-' + actionId,
    actionId,
    version: approval ? 2n : 1n,
    executor: 'browser',
    target: 'reader',
    argsDigest,
  });
  const granted = await measure(phases.claim, () =>
    withLockedTurn(db, deployment, turnId, (turn) => claim(turn, deployment, request, true)),
  );
  expect(granted.alreadyDispatched).toBe(false);
  const receipt = makeReceipt(
    actionId,
    dispatchId,
    'result-' + actionId,
    'completed',
    '{"content":"read"}',
    1,
    2,
  );
  const ack = await measure(phases.receipt, () =>
    withLockedTurn(db, deployment, turnId, async (turn) => {
      const action = await lockAction(turn, actionId);
      verifyGrant(deployment, action, granted.grant);
      return record(turn, action, receipt);
    }),
  );
  const synced = await measure(phases.sync, () =>
    store.sync(
      create(SyncRequestSchema, {
        turnId,
        epoch,
        lastApplied,
        historyRev,
        workerId: 'worker',
        versions,
      }),
    ),
  );
  expect(synced.commands.map((item) => item.kind)).toEqual(
    approval ? ['decision', 'receipt'] : ['receipt'],
  );
  expect(synced.acceptedSeq).toBe(ack.response.acceptedSeq);
  return synced.acceptedSeq;
}
