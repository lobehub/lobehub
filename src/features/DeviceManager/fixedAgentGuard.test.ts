import { describe, expect, it, vi } from 'vitest';

import { runUnlessPinnedByFixedAgents } from './fixedAgentGuard';

const agent = {
  avatar: null,
  backgroundColor: null,
  id: 'agt_1',
  name: null,
  canUnbind: true,
  creator: { avatar: null, fullName: 'Ada', userId: 'user-1', username: null },
  title: 'Build bot',
  visibility: 'public' as const,
};

const run = (
  scope: 'personal' | 'workspace',
  fetchBindings: (deviceId: string) => Promise<{ agents: (typeof agent)[]; hiddenCount: number }>,
) => {
  const onBlocked = vi.fn();
  const proceed = vi.fn();
  const fetch = vi.fn(fetchBindings);
  return {
    fetch,
    onBlocked,
    proceed,
    promise: runUnlessPinnedByFixedAgents({
      device: { deviceId: 'dev-1', scope },
      fetchBindings: fetch,
      onBlocked,
      proceed,
    }),
  };
};

describe('runUnlessPinnedByFixedAgents', () => {
  it('blocks with the pinning agents instead of opening the confirm', async () => {
    const bindings = { agents: [agent], hiddenCount: 0 };
    const { fetch, onBlocked, proceed, promise } = run('workspace', async () => bindings);
    await promise;

    expect(fetch).toHaveBeenCalledWith('dev-1');
    expect(onBlocked).toHaveBeenCalledWith(bindings);
    expect(proceed).not.toHaveBeenCalled();
  });

  it('blocks when only agents the caller cannot see pin the device', async () => {
    const { onBlocked, proceed, promise } = run('workspace', async () => ({
      agents: [],
      hiddenCount: 2,
    }));
    await promise;

    expect(onBlocked).toHaveBeenCalledWith({ agents: [], hiddenCount: 2 });
    expect(proceed).not.toHaveBeenCalled();
  });

  it('opens the confirm when no agent pins the device', async () => {
    const { onBlocked, proceed, promise } = run('workspace', async () => ({
      agents: [],
      hiddenCount: 0,
    }));
    await promise;

    expect(proceed).toHaveBeenCalledOnce();
    expect(onBlocked).not.toHaveBeenCalled();
  });

  it('skips the lookup for personal devices, which no workspace agent can pin', async () => {
    const { fetch, proceed, promise } = run('personal', async () => ({
      agents: [agent],
      hiddenCount: 0,
    }));
    await promise;

    expect(fetch).not.toHaveBeenCalled();
    expect(proceed).toHaveBeenCalledOnce();
  });

  it('falls back to the confirm when the lookup fails (the server guard still applies)', async () => {
    const { onBlocked, proceed, promise } = run('workspace', async () => {
      throw new Error('network');
    });
    await promise;

    expect(proceed).toHaveBeenCalledOnce();
    expect(onBlocked).not.toHaveBeenCalled();
  });
});
