import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { describe, expect, it, vi } from 'vitest';

import type { OneShotChannelSubscription, OneShotRelayDeps } from './oneShot';
import { ONE_SHOT_SUBSCRIBE_TIMEOUT_MS, OneShotRelay } from './oneShot';

const createRelay = (overrides: Partial<OneShotRelayDeps> = {}) => {
  let emit!: (event: AgentStreamEvent) => void;
  let markReady!: () => void;
  const close = vi.fn();
  const deps: OneShotRelayDeps = {
    clientId: () => 'tab-1',
    isAvailable: () => true,
    isDeviceProvider: (provider) => provider === 'ollama',
    onCancel: vi.fn(),
    onExecute: vi.fn(),
    subscribe: vi.fn(async (_channel, onEvent) => {
      emit = onEvent;
      return { close, ready: new Promise<void>((resolve) => (markReady = resolve)) };
    }),
    userId: () => 'user-1',
    ...overrides,
  };
  return {
    close,
    deps,
    emit: (e: AgentStreamEvent) => emit(e),
    markReady: () => markReady(),
    relay: new OneShotRelay(deps),
  };
};

describe('OneShotRelay', () => {
  it('makes the request as-is for a provider the server reaches itself', async () => {
    const { deps, relay } = createRelay();
    const request = vi.fn(async () => 'ok');

    expect(await relay.run('openai', request)).toBe('ok');
    expect(request).toHaveBeenCalledWith();
    expect(deps.subscribe).not.toHaveBeenCalled();
  });

  it('makes the request as-is where the deployment cannot relay', async () => {
    const { deps, relay } = createRelay({ isAvailable: () => false });

    await relay.run('ollama', async () => 'ok');
    expect(deps.subscribe).not.toHaveBeenCalled();
  });

  it('does not wait for the provider state when the provider is not relayed', async () => {
    const whenProvidersKnown = vi.fn(() => new Promise<void>(() => {}));
    const { deps, relay } = createRelay({
      isAvailable: (provider) => provider === 'ollama',
      whenProvidersKnown,
    });

    expect(await relay.run('openai', async () => 'ok')).toBe('ok');
    expect(whenProvidersKnown).not.toHaveBeenCalled();
    expect(deps.subscribe).not.toHaveBeenCalled();
  });

  // Callers drop the browser fetcher when `needsRelay` says so; with no user id
  // yet (session still loading) `run` cannot build a channel, so `needsRelay`
  // must say no and leave the legacy path in place.
  // A custom provider is device-only by its runtime state (a private base URL,
  // `fetchOnClient`), which a page loads after it starts: decided before that,
  // the call would go out without a channel and the server would find no tab.
  it('decides only once the provider runtime state is known', async () => {
    let known = false;
    let markKnown!: () => void;
    const { deps, markReady, relay } = createRelay({
      isDeviceProvider: () => known,
      whenProvidersKnown: () =>
        new Promise<void>((resolve) => {
          markKnown = () => {
            known = true;
            resolve();
          };
        }),
    });
    const request = vi.fn(async () => 'ok');

    const result = relay.run('my-local-proxy', request);
    await Promise.resolve();
    expect(deps.subscribe).not.toHaveBeenCalled();

    markKnown();
    await vi.waitFor(() => expect(deps.subscribe).toHaveBeenCalled());
    markReady();
    expect(await result).toBe('ok');
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ channel: expect.any(String) }));
  });

  it('stops waiting for the provider runtime state once the caller aborts', async () => {
    const { deps, relay } = createRelay({ whenProvidersKnown: () => new Promise(() => {}) });
    const controller = new AbortController();
    const request = vi.fn(async () => 'ok');

    const result = relay.run('ollama', request, { signal: controller.signal });
    controller.abort();

    expect(await result).toBe('ok');
    expect(request).toHaveBeenCalledWith();
    expect(deps.subscribe).not.toHaveBeenCalled();
  });

  it('does not claim the call while the user id is still unknown', async () => {
    const { deps, relay } = createRelay({ userId: () => undefined });
    const request = vi.fn(async () => 'ok');

    expect(relay.needsRelay('ollama')).toBe(false);
    expect(await relay.run('ollama', request)).toBe('ok');
    expect(request).toHaveBeenCalledWith();
    expect(deps.subscribe).not.toHaveBeenCalled();
  });

  it('asks whether the deployment relays this provider', () => {
    const isAvailable = vi.fn(() => true);
    const { relay } = createRelay({ isAvailable });

    relay.needsRelay('ollama');

    expect(isAvailable).toHaveBeenCalledWith('ollama');
  });

  it('subscribes its own channel first, sends it in the headers, executes what it delivers, then releases it', async () => {
    const { close, deps, emit, markReady, relay } = createRelay();
    const request = vi.fn(async (handle?: { channel: string; headers: Record<string, string> }) => {
      emit({ data: { callId: `${handle!.channel}:1` }, type: 'llm_execute' } as any);
      emit({
        data: { callId: `${handle!.channel}:1`, reason: 'timeout' },
        type: 'llm_cancel',
      } as any);
      return 'done';
    });

    const result = relay.run('ollama', request);
    await vi.waitFor(() => expect(deps.subscribe).toHaveBeenCalled());
    // Not sent before the gateway has the subscription.
    expect(request).not.toHaveBeenCalled();
    markReady();

    expect(await result).toBe('done');
    const [channel] = vi.mocked(deps.subscribe).mock.calls[0];
    expect(channel).toMatch(/^llmcall:user-1:[\w-]{8,64}$/);
    expect(request.mock.calls[0][0]).toEqual({
      channel,
      headers: { 'x-lobe-client-id': 'tab-1', 'x-lobe-llm-relay-channel': channel },
    });
    expect(deps.onExecute).toHaveBeenCalledWith({ callId: `${channel}:1` });
    expect(deps.onCancel).toHaveBeenCalledWith({ callId: `${channel}:1`, reason: 'timeout' });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('stops the calls a run relayed on the channel left running once it is released', async () => {
    const endOperation = vi.fn();
    const { close, emit, markReady, relay } = createRelay({ endOperation });

    const result = relay.run('ollama', async () => {
      // A sub-agent's call names the child run, not the channel.
      emit({ data: { callId: 'c1', operationId: 'child-op' }, type: 'llm_execute' } as any);
      return 'given up';
    });
    await vi.waitFor(() => expect(endOperation).not.toHaveBeenCalled());
    markReady();

    expect(await result).toBe('given up');
    expect(endOperation).toHaveBeenCalledWith('child-op');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('reads a lazy provider list only once the provider runtime state is known', async () => {
    let enabled: string[] = [];
    let markKnown!: () => void;
    const { deps, markReady, relay } = createRelay({
      whenProvidersKnown: () =>
        new Promise<void>((resolve) => {
          markKnown = () => {
            enabled = ['openai', 'ollama'];
            resolve();
          };
        }),
    });

    // Read too early, the list would be empty and no channel would open.
    const result = relay.run(
      () => enabled,
      async () => 'ok',
    );
    await Promise.resolve();
    expect(deps.subscribe).not.toHaveBeenCalled();

    markKnown();
    await vi.waitFor(() => expect(deps.subscribe).toHaveBeenCalled());
    markReady();
    expect(await result).toBe('ok');
  });

  it('binds the channel to a scope when asked', async () => {
    const { deps, markReady, relay } = createRelay();

    const result = relay.run('ollama', async () => 'ok', { scope: 'ws_a1b2c3d4e5f6' });
    await vi.waitFor(() => expect(deps.subscribe).toHaveBeenCalled());
    markReady();
    await result;

    const [channel] = vi.mocked(deps.subscribe).mock.calls[0];
    expect(channel).toMatch(/^llmcall:user-1:ws_a1b2c3d4e5f6-[\da-f]{32}$/);
  });

  it('stands by for a list of providers when any of them needs this tab', async () => {
    const { deps, markReady, relay } = createRelay();
    const request = vi.fn(async () => 'ok');

    expect(await relay.run(['openai'], request)).toBe('ok');
    expect(deps.subscribe).not.toHaveBeenCalled();

    const result = relay.run(['openai', 'ollama'], request);
    await vi.waitFor(() => expect(deps.subscribe).toHaveBeenCalled());
    markReady();
    expect(await result).toBe('ok');
    expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({ channel: expect.stringMatching(/^llmcall:user-1:/) }),
    );
  });

  it('releases the channel when the request fails', async () => {
    const { close, markReady, relay } = createRelay();
    const result = relay.run('ollama', async () => {
      throw new Error('boom');
    });
    markReady();

    await expect(result).rejects.toThrow('boom');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('goes ahead once the subscription takes too long, so the server reports the failure', async () => {
    vi.useFakeTimers();
    try {
      const { relay } = createRelay();
      const request = vi.fn(async () => 'ok');
      const result = relay.run('ollama', request);

      await vi.advanceTimersByTimeAsync(ONE_SHOT_SUBSCRIBE_TIMEOUT_MS);
      expect(await result).toBe('ok');
    } finally {
      vi.useRealTimers();
    }
  });

  // The v1 path fetches a gateway token before it subscribes: a stalled token
  // request must not hold the caller's request up past the same timeout, and
  // a subscription that lands late is still released.
  it('bounds the subscription setup itself by the timeout and releases a late subscription', async () => {
    vi.useFakeTimers();
    try {
      const close = vi.fn();
      let finishSetup!: () => void;
      const { relay } = createRelay({
        subscribe: vi.fn(
          () =>
            new Promise<OneShotChannelSubscription>((resolve) => {
              finishSetup = () => resolve({ close, ready: Promise.resolve() });
            }),
        ),
      });
      const request = vi.fn(async () => 'ok');
      const result = relay.run('ollama', request);

      await vi.advanceTimersByTimeAsync(ONE_SHOT_SUBSCRIBE_TIMEOUT_MS);
      expect(await result).toBe('ok');
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({ channel: expect.any(String) }),
      );

      finishSetup();
      await vi.advanceTimersByTimeAsync(0);
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops waiting for the subscription once the caller aborts', async () => {
    vi.useFakeTimers();
    try {
      const { relay } = createRelay({
        subscribe: vi.fn(() => new Promise<OneShotChannelSubscription>(() => {})),
      });
      const controller = new AbortController();
      const request = vi.fn(async () => 'ok');
      const result = relay.run('ollama', request, { signal: controller.signal });

      controller.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(request).toHaveBeenCalledTimes(1);
      expect(await result).toBe('ok');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not wait for the subscription when the caller already aborted', async () => {
    vi.useFakeTimers();
    try {
      const { relay } = createRelay({
        subscribe: vi.fn(() => new Promise<OneShotChannelSubscription>(() => {})),
      });
      const controller = new AbortController();
      controller.abort();
      const request = vi.fn(async () => 'ok');

      const result = relay.run('ollama', request, { signal: controller.signal });
      await vi.advanceTimersByTimeAsync(0);
      expect(request).toHaveBeenCalledTimes(1);
      expect(await result).toBe('ok');
    } finally {
      vi.useRealTimers();
    }
  });

  it('still makes the request when the subscription setup fails', async () => {
    const { relay } = createRelay({
      subscribe: vi.fn(async () => {
        throw new Error('token request failed');
      }),
    });
    const request = vi.fn(async () => 'ok');

    expect(await relay.run('ollama', request)).toBe('ok');
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ channel: expect.any(String) }));
  });
});
