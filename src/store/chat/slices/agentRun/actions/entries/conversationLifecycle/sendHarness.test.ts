import type { ChatTopic, GlobalServerConfig } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as gatewayMode from '@/helpers/gatewayMode';
import { topicService } from '@/services/topic';
import * as agentStore from '@/store/agent';
import type { ChatStore } from '@/store/chat/store';

import { externalLoopDevice, resolveComposerRuntime, resolveSendHarness } from './sendHarness';

describe('external CLI loop selection', () => {
  it('pins the configured device or this desktop and never picks a device for an ordinary model', () => {
    expect(externalLoopDevice({ boundDeviceId: 'pinned' }, 'claude-code', 'desktop')).toEqual({
      deviceId: 'pinned',
      unsupported: false,
    });
    expect(
      externalLoopDevice({ heterogeneousProvider: { type: 'claude-code' } }, 'external', 'desktop'),
    ).toEqual({ deviceId: 'desktop', unsupported: false });
    expect(externalLoopDevice(undefined, 'model', 'desktop')).toBeUndefined();
  });
  it('routes a signed-in desktop CLI through Go and never uses the current computer for a workspace', () => {
    const desktop = {
      model: 'codex',
      go: true,
      desktopId: 'local',
      isGatewayMode: true,
      isWorkspaceAgent: false,
    };
    expect(resolveComposerRuntime(desktop)).toMatchObject({
      external: { deviceId: 'local', unsupported: false },
      runtimeType: 'gateway',
    });
    expect(resolveComposerRuntime({ ...desktop, workspaceScoped: true })).toMatchObject({
      external: { unsupported: true },
      runtimeType: 'gateway',
    });
    expect(resolveComposerRuntime({ ...desktop, go: false }).external).toBeUndefined();
  });
  it.each([
    { executionTarget: 'device' as const },
    { executionTarget: 'sandbox' as const },
    { executionTarget: 'none' as const },
    { heterogeneousProvider: { type: 'claude-code' as const, command: 'private' } },
    { heterogeneousProvider: { type: 'claude-code' as const, authMode: 'api' as const } },
    { heterogeneousProvider: { type: 'claude-code' as const, env: { TOKEN: 'private' } } },
  ])('blocks unsupported targets and launch overrides before dispatch', (agency) => {
    expect(externalLoopDevice(agency, 'claude-code', 'desktop')?.unsupported).toBe(true);
  });
});

const context = { agentId: 'a', scope: 'main' as const, topicId: 't' };
const bound = { id: 't', metadata: { harness: 'go-v1' } } as ChatTopic;
const goConfig = {
  goAgentGatewayAgentIds: ['a'],
  goAgentGatewayUrl: 'https://go.example',
} as GlobalServerConfig;
const store = (topic?: ChatTopic) => () =>
  ({ topicDataMap: {}, topicDetailMap: { t: topic } }) as unknown as ChatStore;

describe('resolveSendHarness', () => {
  afterEach(() => vi.restoreAllMocks());

  it('keeps the saved agent default for members without permission to configure it', async () => {
    vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue({
      goAgentGatewayUrl: goConfig.goAgentGatewayUrl,
    } as GlobalServerConfig);
    vi.spyOn(agentStore, 'getAgentStoreState').mockReturnValue({
      agentMap: { a: { chatConfig: { newTopicHarness: 'go-v1' } } },
    } as unknown as ReturnType<typeof agentStore.getAgentStoreState>);
    expect(await resolveSendHarness(store(), { ...context, topicId: null })).toMatchObject({
      go: true,
      unavailable: false,
    });
  });

  it('resolves a deep link before choosing an execution transport', async () => {
    vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue(goConfig);
    vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue(bound);
    expect(await resolveSendHarness(store(), context)).toEqual({
      boundTopic: bound,
      go: true,
      unavailable: false,
    });
  });

  it('does not dispatch an unknown deep link through legacy if the lookup fails', async () => {
    vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue(goConfig);
    vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue(null);
    expect((await resolveSendHarness(store(), context)).unavailable).toBe(true);
  });

  it('preserves a cached binding without a gateway endpoint', async () => {
    vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue({} as GlobalServerConfig);
    const read = vi.spyOn(topicService, 'getTopicDetail');
    expect(await resolveSendHarness(store(bound), context)).toMatchObject({
      go: true,
      unavailable: true,
    });
    expect(read).not.toHaveBeenCalled();
  });

  it('does not enable a private rollout for a visitor', async () => {
    vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue(goConfig);
    expect(
      (await resolveSendHarness(store(), { ...context, agentShareId: 'visitor', topicId: null }))
        .go,
    ).toBe(false);
  });
});
