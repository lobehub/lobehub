import { afterEach, describe, expect, it, vi } from 'vitest';

import * as agentStore from '@/store/agent';
import * as serverConfigStore from '@/store/serverConfig';

import { usesGoHarness } from './agentHarness';

const mock = (goAgentGatewayUrl?: string) => {
  vi.spyOn(serverConfigStore, 'getServerConfigStoreState').mockReturnValue({
    serverConfig: { goAgentGatewayUrl },
  } as ReturnType<typeof serverConfigStore.getServerConfigStoreState>);
  vi.spyOn(agentStore, 'getAgentStoreState').mockReturnValue({
    agentMap: { enabled: { chatConfig: { newTopicHarness: 'go-v1' } }, plain: {} },
  } as unknown as ReturnType<typeof agentStore.getAgentStoreState>);
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('usesGoHarness', () => {
  it('starts a new topic of an enabled agent on the new engine', () => {
    mock('https://go.example');
    expect(usesGoHarness('enabled', null, undefined)).toBe(true);
    expect(usesGoHarness('plain', null, undefined)).toBe(false);
  });

  // The setting is shown and saved everywhere, so an enabled agent also exists where there is no
  // new engine, and often no gateway at all.
  it('leaves a new topic to the previous engine where the new one is not deployed', () => {
    mock();
    expect(usesGoHarness('enabled', null, undefined)).toBe(false);
  });
});
