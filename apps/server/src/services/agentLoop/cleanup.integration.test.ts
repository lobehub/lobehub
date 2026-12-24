import './recoveryMocks.testHelper';

import type { LoopReservation } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { settleAgentRunFee } from '@/business/server/agent-run/runFee';
import { agentOperations } from '@/database/schemas';

import { drainAdmissions, freezeSettlement } from './admission';
import { interruptedDuration } from './cleanup';
import { records } from './execution';
import { db, deployment, expireQueue, fixture } from './recovery.testHelper';
import { type LoopState } from './state';
import { withLockedTurn } from './transaction';
import { runtimeFixture } from './turnFixture';

const remove = async (id: string) => db.delete(agentOperations).where(eq(agentOperations.id, id));

describe('the bill of a turn whose operation is gone', () => {
  it('accounts only through the last confirmed heartbeat for an out-of-band cascade', async () => {
    const { turnId } = await fixture();
    const state = records(db, turnId, 1n);
    const grant = await state.get<LoopReservation>('handoff', 'reservation');
    const head = await state.get<LoopState>('head', 'state');
    await state.write(
      'handoff',
      'reservation',
      { ...grant!.data, startedAtMs: 1000 },
      grant!.version,
    );
    await state.write(
      'head',
      'state',
      { ...head!.data, waitDurationMs: 5000, lastHeartbeatMs: 35000 },
      head!.version,
    );
    await remove(turnId);
    expireQueue('admission');
    await drainAdmissions(db, deployment.LOOP_DEPLOYMENT_ID);
    expect(settleAgentRunFee).toHaveBeenCalledWith(
      expect.objectContaining({ durationMs: 29000, operationId: turnId }),
    );
    expect(runtimeFixture.values.has(turnId)).toBe(false);
    expect(runtimeFixture.retireTrace).toHaveBeenCalledOnce();
  });
  it('preserves a frozen final fee and does not treat a resumed wait as terminal', async () => {
    const { turnId } = await fixture();
    await withLockedTurn(db, deployment, turnId, (turn) =>
      freezeSettlement(turn.db, turnId, 'max_steps', 2000),
    );
    const grant = (await records(db, turnId, 1n).get<LoopReservation>('handoff', 'reservation'))!
      .data;
    expect(interruptedDuration(grant, undefined, Date.now() + 60000)).toBe(2000);
    const resumed = { ...grant, startedAtMs: 1000, parked: true };
    expect(interruptedDuration(resumed, { phase: 'parked' } as LoopState, 250000)).toBe(2000);
    expect(
      interruptedDuration(resumed, {
        phase: 'claimed',
        lastHeartbeatMs: 105000,
        waitDurationMs: 100000,
      } as LoopState),
    ).toBe(4000);
    expect(
      interruptedDuration({ ...grant, durationMs: undefined, startedAtMs: undefined }),
    ).toBeUndefined();
  });
});
