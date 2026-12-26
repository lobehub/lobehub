import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BusinessModelListGuard } from '@/business/client/hooks/useBusinessModelListGuard';

import { useHomeModelSwitch } from './useHomeModelSwitch';

const testState = vi.hoisted(() => ({
  agent: {
    agentMap: { 'agent-1': {} } as Record<string, object>,
    enableAgentMode: false,
    updateAgentConfigById: vi.fn(),
  },
  guard: {} as BusinessModelListGuard,
  modeConfig: {} as { chatConfig?: { enableAgentMode?: boolean } },
  selection: {
    canDisplayModel: true,
    canSelectModel: true,
    model: 'shared-model',
    provider: 'lobehub',
    selectModel: vi.fn(),
    selectionLockReason: undefined as 'fixedByAgent' | 'useOnly' | undefined,
    usesWorkspaceMemberSelection: false,
  },
}));

vi.mock('@/business/client/hooks/useBusinessAgentMode', () => ({
  useBusinessModelModeConfig: () => (config: object) => ({ ...config, ...testState.modeConfig }),
}));

vi.mock('@/business/client/hooks/useBusinessModelListGuard', () => ({
  useBusinessModelListGuard: () => testState.guard,
}));

vi.mock('@/features/ChatInput/hooks/useAgentModelSelection', () => ({
  useAgentModelSelection: () => testState.selection,
}));

vi.mock('@/store/agent', () => {
  const useAgentStore = (selector: (s: typeof testState.agent) => unknown) =>
    selector(testState.agent);
  useAgentStore.getState = () => testState.agent;
  return { useAgentStore };
});

vi.mock('@/store/agent/selectors', () => ({
  agentByIdSelectors: {
    getAgentEnableModeById: () => (s: typeof testState.agent) => s.enableAgentMode,
  },
}));

const target = { model: 'minimax-m3.1-flash', provider: 'lobehub' };

describe('useHomeModelSwitch', () => {
  beforeEach(() => {
    testState.agent.agentMap = { 'agent-1': {} };
    testState.agent.enableAgentMode = false;
    testState.agent.updateAgentConfigById = vi.fn();
    testState.guard = {};
    testState.modeConfig = {};
    testState.selection = {
      canDisplayModel: true,
      canSelectModel: true,
      model: 'shared-model',
      provider: 'lobehub',
      selectModel: vi.fn().mockResolvedValue(true),
      selectionLockReason: undefined,
      usesWorkspaceMemberSelection: false,
    };
  });

  it('reads and writes the member override on a shared Workspace Agent', async () => {
    // The Workspace Inbox: the input trigger shows the member's own pick, not
    // the Agent row's model.
    testState.selection.model = 'gemini-4-argon';
    testState.selection.usesWorkspaceMemberSelection = true;

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));
    expect(result.current.model).toBe('gemini-4-argon');

    let outcome: string | undefined;
    await act(async () => {
      outcome = await result.current.switchModel(target);
    });

    expect(outcome).toBe('switched');
    expect(testState.selection.selectModel).toHaveBeenCalledWith(target, {
      rethrow: true,
      showErrorMessage: false,
    });
    expect(testState.agent.updateAgentConfigById).not.toHaveBeenCalled();
  });

  it('reports the model in use against the member override', async () => {
    testState.selection.model = target.model;
    testState.selection.usesWorkspaceMemberSelection = true;
    // Leaving Agent mode never applies to a member override.
    testState.modeConfig = { chatConfig: { enableAgentMode: false } };
    testState.agent.enableAgentMode = true;

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));

    await expect(result.current.switchModel(target)).resolves.toBe('inUse');
    expect(testState.selection.selectModel).not.toHaveBeenCalled();
  });

  it('still switches the Agent row out of Agent mode for the same model', async () => {
    testState.selection.model = target.model;
    testState.modeConfig = { chatConfig: { enableAgentMode: false } };
    testState.agent.enableAgentMode = true;

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));

    await expect(result.current.switchModel(target)).resolves.toBe('switched');
  });

  it('waits for the Agent config before switching', async () => {
    testState.agent.agentMap = {};

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));

    expect(result.current.isReady).toBe(false);
    await expect(result.current.switchModel(target)).resolves.toBe('loading');
    expect(testState.selection.selectModel).not.toHaveBeenCalled();
  });

  it('waits for access and the member preference before switching', async () => {
    testState.selection.canDisplayModel = false;
    testState.selection.canSelectModel = false;

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));

    expect(result.current.isReady).toBe(false);
    await expect(result.current.switchModel(target)).resolves.toBe('loading');
    expect(testState.selection.selectModel).not.toHaveBeenCalled();
  });

  it('reports a locked model with the reason the input trigger shows', async () => {
    testState.selection.canSelectModel = false;
    testState.selection.selectionLockReason = 'fixedByAgent';

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));

    expect(result.current.lockTip).toBe('chat:input.modelFixedTip');
    await expect(result.current.switchModel(target)).resolves.toBe('locked');
    expect(testState.selection.selectModel).not.toHaveBeenCalled();
  });

  it('reports a rejected write as failed', async () => {
    testState.selection.selectModel = vi.fn().mockRejectedValue(new Error('denied'));

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));

    await expect(result.current.switchModel(target)).resolves.toBe('failed');
  });

  it('waits for the model list guard to settle before switching', async () => {
    const onRestrictedModelClick = vi.fn();
    testState.guard = {
      isModelRestricted: () => true,
      isReady: false,
      onRestrictedModelClick,
    };

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));

    expect(result.current.isReady).toBe(false);
    await expect(result.current.switchModel(target)).resolves.toBe('loading');
    expect(onRestrictedModelClick).not.toHaveBeenCalled();
    expect(testState.selection.selectModel).not.toHaveBeenCalled();
  });

  it('blocks a restricted model and invokes onRestrictedModelClick', async () => {
    const onRestrictedModelClick = vi.fn();
    testState.guard = {
      isModelRestricted: (modelId, providerId) =>
        modelId === target.model && providerId === target.provider,
      onRestrictedModelClick,
    };

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));

    expect(result.current.isModelRestricted(target)).toBe(true);
    await expect(result.current.switchModel(target)).resolves.toBe('restricted');
    expect(onRestrictedModelClick).toHaveBeenCalledWith(target.model, target.provider);
    expect(testState.selection.selectModel).not.toHaveBeenCalled();
  });

  it('reports restricted instead of inUse when the saved model is now restricted', async () => {
    const onRestrictedModelClick = vi.fn();
    testState.selection.model = target.model;
    testState.selection.provider = target.provider;
    testState.guard = {
      isModelRestricted: () => true,
      onRestrictedModelClick,
    };

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));

    await expect(result.current.switchModel(target)).resolves.toBe('restricted');
    expect(onRestrictedModelClick).toHaveBeenCalledWith(target.model, target.provider);
    expect(testState.selection.selectModel).not.toHaveBeenCalled();
  });

  it('reports locked before restricted when the Agent selection is locked', async () => {
    const onRestrictedModelClick = vi.fn();
    testState.selection.canSelectModel = false;
    testState.selection.selectionLockReason = 'fixedByAgent';
    testState.guard = {
      isModelRestricted: () => true,
      onRestrictedModelClick,
    };

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));

    await expect(result.current.switchModel(target)).resolves.toBe('locked');
    expect(onRestrictedModelClick).not.toHaveBeenCalled();
    expect(testState.selection.selectModel).not.toHaveBeenCalled();
  });

  it('prefers restricted over disabled reason when both predicates match', async () => {
    const onRestrictedModelClick = vi.fn();
    testState.guard = {
      getModelDisabledReason: () => 'ceiling',
      isModelRestricted: () => true,
      onRestrictedModelClick,
    };

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));

    expect(result.current.getDisabledReason(target)).toBeUndefined();
    await expect(result.current.switchModel(target)).resolves.toBe('restricted');
    expect(onRestrictedModelClick).toHaveBeenCalledWith(target.model, target.provider);
  });

  it('blocks an unrestricted model with a disabled reason', async () => {
    const onDisabledModelClick = vi.fn();
    const onRestrictedModelClick = vi.fn();
    testState.guard = {
      getModelDisabledReason: () => 'Tier limit',
      onDisabledModelClick,
      onRestrictedModelClick,
    };

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));

    expect(result.current.getDisabledReason(target)).toBe('Tier limit');
    await expect(result.current.switchModel(target)).resolves.toBe('disabled');
    expect(onDisabledModelClick).toHaveBeenCalledWith(target.model, target.provider);
    expect(onRestrictedModelClick).not.toHaveBeenCalled();
    expect(testState.selection.selectModel).not.toHaveBeenCalled();
  });

  it('blocks an unrestricted hidden model', async () => {
    const onDisabledModelClick = vi.fn();
    testState.guard = {
      isModelHidden: () => true,
      onDisabledModelClick,
    };

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));

    await expect(result.current.switchModel(target)).resolves.toBe('disabled');
    expect(onDisabledModelClick).toHaveBeenCalledWith(target.model, target.provider);
    expect(testState.selection.selectModel).not.toHaveBeenCalled();
  });

  it('cancels switching when onBeforeModelSelect returns false', async () => {
    const onBeforeModelSelect = vi.fn().mockResolvedValue(false);
    testState.guard = { onBeforeModelSelect };

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));

    await expect(result.current.switchModel(target)).resolves.toBe('cancelled');
    expect(onBeforeModelSelect).toHaveBeenCalledWith(target.model, target.provider);
    expect(testState.selection.selectModel).not.toHaveBeenCalled();
  });

  it('switches when onBeforeModelSelect returns true', async () => {
    const onBeforeModelSelect = vi.fn().mockResolvedValue(true);
    testState.guard = { onBeforeModelSelect };

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));

    await expect(result.current.switchModel(target)).resolves.toBe('switched');
    expect(onBeforeModelSelect).toHaveBeenCalledWith(target.model, target.provider);
    expect(testState.selection.selectModel).toHaveBeenCalledWith(target, {
      rethrow: true,
      showErrorMessage: false,
    });
  });

  it('skips onBeforeModelSelect when the target model is already in use', async () => {
    const onBeforeModelSelect = vi.fn().mockResolvedValue(false);
    testState.selection.model = target.model;
    testState.selection.provider = target.provider;
    testState.guard = { onBeforeModelSelect };

    const { result } = renderHook(() => useHomeModelSwitch('agent-1'));

    await expect(result.current.switchModel(target)).resolves.toBe('inUse');
    expect(onBeforeModelSelect).not.toHaveBeenCalled();
  });
});
