import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as ComposeStyle from '@/services/agentVoice/speakingLines';
import type * as VoiceSetup from '@/services/agentVoice/voiceSetup';

import { useSpeakingLines } from './useSpeakingLines';

const state = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  updateConfig: vi.fn(),
  writeLines: vi.fn(),
  writeSetup: vi.fn(),
}));

vi.mock('../store', () => ({
  useStoreApi: () => ({ getState: () => ({ config: state.config }) }),
}));
vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (s: unknown) => unknown) =>
    selector({ updateAgentConfigById: state.updateConfig }),
}));
vi.mock('@/store/agent/selectors', () => ({
  agentByIdSelectors: { getAgentSystemRoleById: () => () => '读论文' },
  agentSelectors: { getAgentMetaById: () => () => ({ name: '苏芒' }) },
  builtinAgentSelectors: { isInboxAgent: () => false },
}));
vi.mock('@/store/global/helpers', () => ({
  globalHelpers: { getCurrentLanguage: () => 'zh-CN' },
}));
vi.mock('@/services/agentVoice/speakingLines', async (original) => ({
  ...(await original<typeof ComposeStyle>()),
  writeSpeakingLines: state.writeLines,
}));
vi.mock('@/services/agentVoice/voiceSetup', async (original) => ({
  ...(await original<typeof VoiceSetup>()),
  writeVoiceSetup: state.writeSetup,
}));

const setup = {
  openingMessage: '论文丢过来',
  openingQuestions: ['看看 [[论文链接]]'],
  workingStatus: '翻仓库找反例',
};

const pickAndApply = async (onApply: (style: string) => Promise<void>) => {
  const { result } = renderHook(() =>
    useSpeakingLines({ agentId: 'agent-a', heading: '像这样：', onApply, style: '旧风格' }),
  );
  await act(() => result.current.generate());
  act(() => result.current.setPicked(['行吧']));
  await act(async () => result.current.apply());
  return result;
};

describe('useSpeakingLines', () => {
  beforeEach(() => {
    state.config = { chatConfig: { workingStatusText: '忙' }, openingMessage: '我是苏芒。' };
    state.updateConfig.mockReset().mockResolvedValue(undefined);
    state.writeLines.mockReset().mockResolvedValue({ lines: ['诶 等等', '行吧'], typing: '短句' });
    state.writeSetup.mockReset().mockResolvedValue(setup);
  });

  it('writes the rest of the setup from the picked lines once the style is saved', async () => {
    let styleSaved = () => {};
    const onApply = vi.fn(() => new Promise<void>((resolve) => (styleSaved = resolve)));
    const result = await pickAndApply(onApply);

    expect(onApply).toHaveBeenCalledWith('短句\n\n像这样：\n行吧');
    expect(state.writeSetup.mock.calls[0][0]).toMatchObject({
      lines: ['行吧'],
      openingMessage: '我是苏芒。',
      typing: '短句',
    });
    expect(result.current.status).toBe('settingUp');
    expect(result.current.canUndo).toBe(false);
    expect(state.updateConfig).not.toHaveBeenCalled();

    await act(async () => styleSaved());
    expect(state.updateConfig).toHaveBeenCalledWith(
      'agent-a',
      {
        chatConfig: { workingStatusText: '翻仓库找反例' },
        openingMessage: '论文丢过来',
        openingQuestions: ['看看 [[论文链接]]'],
      },
      { rethrow: true },
    );

    state.updateConfig.mockRejectedValueOnce(new Error('network'));
    await act(() => result.current.undo());
    expect(result.current.canUndo).toBe(true);

    await act(() => result.current.undo());
    expect(state.updateConfig).toHaveBeenLastCalledWith(
      'agent-a',
      {
        chatConfig: { speakingStyle: '旧风格', workingStatusText: '忙' },
        openingMessage: '我是苏芒。',
        openingQuestions: [],
      },
      { rethrow: true },
    );
    expect(result.current.canUndo).toBe(false);
  });

  it('keeps the style and offers another try when the setup does not come back', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    state.writeSetup.mockRejectedValueOnce(new Error('timeout'));
    const result = await pickAndApply(vi.fn().mockResolvedValue(undefined));

    await waitFor(() => expect(result.current.status).toBe('setupFailed'));
    await act(async () => result.current.retrySetUp());

    expect(state.writeSetup.mock.calls[1][0]).toMatchObject({ lines: ['行吧'], typing: '短句' });
    expect(state.updateConfig).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('idle');
  });

  it('saves the same setup again when only the save failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // The store keeps showing what it could not save.
    state.updateConfig.mockImplementationOnce(async (_, patch) => {
      state.config = patch;
      throw new Error('network');
    });
    const result = await pickAndApply(vi.fn().mockResolvedValue(undefined));
    expect(result.current.status).toBe('setupFailed');

    await act(async () => result.current.retrySetUp());

    expect(state.writeSetup).toHaveBeenCalledTimes(1);
    expect(state.updateConfig.mock.calls[1]).toEqual(state.updateConfig.mock.calls[0]);
    expect(result.current.status).toBe('idle');
  });
});
