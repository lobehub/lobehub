import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useTopicModelSwitch } from './useTopicModelSwitch';

interface ModelPin {
  model: string;
  provider: string;
}

const state = vi.hoisted(() => ({
  /** `undefined`: the host publishes no topic; `null`: its conversation has none. */
  composerTopicId: undefined as string | null | undefined,
  globalActiveTopicId: undefined as string | undefined,
  pendingNewTopicModel: undefined as (ModelPin & { agentId: string }) | undefined,
  selectModel: vi.fn(),
  setPendingNewTopicModel: vi.fn(),
  topicModels: {} as Record<string, ModelPin>,
  updateTopicModel: vi.fn(),
}));

vi.mock('../../store', () => ({
  useChatInputStore: (selector: (s: object) => unknown) =>
    selector({ agentId: 'agent-id', topicId: state.composerTopicId }),
}));

// Store boundary: the real topic selectors run against this state.
vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: object) => unknown) =>
    selector({
      activeTopicId: state.globalActiveTopicId,
      pendingNewTopicModel: state.pendingNewTopicModel,
      setPendingNewTopicModel: state.setPendingNewTopicModel,
      topicDataMap: {},
      useFetchTopicDetail: () => {},
      topicDetailMap: Object.fromEntries(
        Object.entries(state.topicModels).map(([id, pin]) => [id, { id, ...pin }]),
      ),
      updateTopicModel: state.updateTopicModel,
    }),
}));

const picked = { model: 'picked-model', provider: 'picked' };

const renderSwitch = (canSelectModel = true) =>
  renderHook(() =>
    useTopicModelSwitch({
      canSelectModel,
      model: 'agent-model',
      provider: 'agent-provider',
      selectModel: state.selectModel,
    }),
  );

beforeEach(() => {
  state.composerTopicId = undefined;
  state.globalActiveTopicId = 'outer-topic';
  state.topicModels = {
    'outer-topic': { model: 'outer-model', provider: 'outer-provider' },
    'own-topic': { model: 'own-model', provider: 'own-provider' },
  };
  state.pendingNewTopicModel = undefined;
  state.selectModel.mockReset();
  state.setPendingNewTopicModel.mockReset();
  state.updateTopicModel.mockReset();
});

describe('useTopicModelSwitch', () => {
  // A page copilot embedded beside a chat runs with `topicId: null` while the
  // outer chat's topic is still the global active one.
  it('shows and switches the agent model when the composer conversation has no topic', async () => {
    state.composerTopicId = null;
    const { result } = renderSwitch();

    expect(result.current).toMatchObject({ model: 'agent-model', provider: 'agent-provider' });
    await act(() => result.current.switchModel(picked));

    expect(state.selectModel).toHaveBeenCalledWith(picked);
    expect(state.updateTopicModel).not.toHaveBeenCalled();
  });

  it('shows and switches the model a blank conversation carried over, not the agent default', async () => {
    state.composerTopicId = null;
    state.pendingNewTopicModel = { agentId: 'agent-id', model: 'carried', provider: 'carried-p' };
    const { result } = renderSwitch();

    expect(result.current).toMatchObject({ model: 'carried', provider: 'carried-p' });
    await act(() => result.current.switchModel(picked));

    expect(state.setPendingNewTopicModel).toHaveBeenCalledWith({ agentId: 'agent-id', ...picked });
    expect(state.selectModel).not.toHaveBeenCalled();
  });

  it("ignores another agent's carried model", () => {
    state.composerTopicId = null;
    state.pendingNewTopicModel = { agentId: 'other-agent', model: 'carried', provider: 'p' };
    const { result } = renderSwitch();

    expect(result.current).toMatchObject({ model: 'agent-model', provider: 'agent-provider' });
  });

  it("shows and pins the composer's own topic, not the global active topic", async () => {
    state.composerTopicId = 'own-topic';
    const { result } = renderSwitch();

    expect(result.current).toMatchObject({ model: 'own-model', provider: 'own-provider' });
    await act(() => result.current.switchModel(picked));

    expect(state.updateTopicModel).toHaveBeenCalledWith('own-topic', picked);
    expect(state.selectModel).not.toHaveBeenCalled();
  });

  it('follows the global active topic when the host publishes no topic', async () => {
    const { result } = renderSwitch();

    expect(result.current).toMatchObject({ model: 'outer-model', provider: 'outer-provider' });
    await act(() => result.current.switchModel(picked));

    expect(state.updateTopicModel).toHaveBeenCalledWith('outer-topic', picked);
  });

  it('ignores a switch when the model cannot be selected', async () => {
    state.composerTopicId = 'own-topic';
    const { result } = renderSwitch(false);

    await act(() => result.current.switchModel(picked));

    expect(state.updateTopicModel).not.toHaveBeenCalled();
    expect(state.selectModel).not.toHaveBeenCalled();
  });
});
