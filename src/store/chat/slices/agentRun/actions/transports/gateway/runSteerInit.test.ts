import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/store/agent';
import { watchSteerRestart } from '@/store/chat/slices/agentRun/actions/lifecycle/steerRestart';
import type { ChatStore } from '@/store/chat/store';
import { useUserStore } from '@/store/user';

import {
  prepareGatewayRunMetadata,
  resolveSendSteerMetadata,
  watchRunIfSteerUnsupported,
} from './runSteerInit';
import { resetRememberedRuntimeSteer } from './steerCapability';

vi.mock('@/store/chat/slices/agentRun/actions/lifecycle/steerRestart', () => ({
  watchSteerRestart: vi.fn(async () => {}),
}));

const context = { agentId: 'agt-1', topicId: 'tpc-1' };

describe('runSteerInit', () => {
  beforeEach(() => {
    resetRememberedRuntimeSteer();
    vi.mocked(watchSteerRestart).mockClear();
    useAgentStore.setState({ agentMap: {} });
    useUserStore.setState(useUserStore.getInitialState());
  });

  afterEach(() => {
    resetRememberedRuntimeSteer();
  });

  it('records Codex liveSteer on Turn 1 and reuses it on Turn 2 when dispatch omits it', () => {
    useAgentStore.setState({
      agentMap: {
        'agt-1': {
          agencyConfig: {
            boundDeviceId: 'dev-1',
            executionTarget: 'device',
            heterogeneousProvider: { type: 'codex' },
          },
          steerCapability: 'runtime',
        },
      },
    });
    const fakeStore = { topicDataMap: {} } as unknown as ChatStore;
    const get = () => fakeStore;

    // Turn 1: server dispatch resolves `--codex-app-server` -> `liveSteer: true`.
    const turn1 = prepareGatewayRunMetadata({
      context,
      get,
      heteroType: 'codex',
      liveSteer: true,
      operationId: 'op-1',
      topicId: 'tpc-1',
    });
    expect(turn1).toEqual({
      heteroType: 'codex',
      liveSteer: true,
      serverOperationId: 'op-1',
    });

    // Turn 2 (e.g. deferred dispatch without liveSteer in response) reuses Turn 1's report.
    const turn2 = prepareGatewayRunMetadata({
      context,
      get,
      heteroType: 'codex',
      operationId: 'op-2',
      topicId: 'tpc-1',
    });
    expect(turn2).toEqual({
      heteroType: 'codex',
      liveSteer: true,
      serverOperationId: 'op-2',
    });

    // sendMessage preflight on Turn 2 also reuses Turn 1's report from millisecond 0.
    expect(resolveSendSteerMetadata(context)).toEqual({ liveSteer: true });
  });

  it('watches unsteerable runs immediately so restartUnsteerableRun acts without waiting for stream_start', () => {
    const fakeStore = {} as ChatStore;
    const get = () => fakeStore;

    watchRunIfSteerUnsupported({ steerUnsupported: true }, { context, get, operationId: 'op-1' });
    expect(watchSteerRestart).toHaveBeenCalledWith({ context, get, operationId: 'op-1' });

    vi.mocked(watchSteerRestart).mockClear();
    watchRunIfSteerUnsupported({ liveSteer: true }, { context, get, operationId: 'op-2' });
    watchRunIfSteerUnsupported({}, { context, get, operationId: 'op-3' });
    expect(watchSteerRestart).not.toHaveBeenCalled();
  });

  it('seeds sendMessage from the loaded agent steerCapability', () => {
    useAgentStore.setState({
      agentMap: {
        'agt-cc': {
          agencyConfig: { heterogeneousProvider: { type: 'claude-code' } },
          steerCapability: 'supported',
        },
        'agt-oc': {
          agencyConfig: { heterogeneousProvider: { type: 'opencode' } },
          steerCapability: 'unsupported',
        },
      },
    });

    expect(resolveSendSteerMetadata({ agentId: 'agt-cc', topicId: 'tpc-1' })).toEqual({
      liveSteer: true,
    });
    expect(resolveSendSteerMetadata({ agentId: 'agt-oc', topicId: 'tpc-1' })).toEqual({
      steerUnsupported: true,
    });
  });
});
