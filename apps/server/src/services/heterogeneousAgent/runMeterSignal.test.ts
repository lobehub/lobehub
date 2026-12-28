import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { describe, expect, it } from 'vitest';

import { resolveRunMeterSignal } from './runMeterSignal';

const event = (type: string, data: unknown = {}) =>
  ({ data, operationId: 'op', stepIndex: 0, timestamp: 0, type }) as AgentStreamEvent;
const heartbeat = event('step_complete', { phase: 'operation_heartbeat' });

describe('resolveRunMeterSignal', () => {
  it('ignores output and other step events', () => {
    expect(
      resolveRunMeterSignal([
        event('stream_chunk'),
        event('step_complete', { phase: 'turn_metadata' }),
      ]),
    ).toBeUndefined();
  });

  it('starts work with a turn', () => {
    expect(resolveRunMeterSignal([event('stream_start'), event('stream_chunk')])).toEqual({
      state: 'working',
    });
  });

  it('keeps a run waiting through the heartbeats sent while a question is open', () => {
    expect(resolveRunMeterSignal([event('agent_intervention_request'), heartbeat])).toEqual({
      state: 'waiting',
    });
    expect(resolveRunMeterSignal([heartbeat])).toEqual({});
  });

  it('takes the last state of a batch', () => {
    expect(
      resolveRunMeterSignal([
        event('agent_intervention_request'),
        event('agent_intervention_response'),
      ]),
    ).toEqual({ state: 'working' });
  });
});
