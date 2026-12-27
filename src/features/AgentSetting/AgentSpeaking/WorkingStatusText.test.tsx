import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import WorkingStatusText from './WorkingStatusText';

const state = vi.hoisted(() => ({
  disabled: false,
  updateChatConfig: vi.fn(),
  workingStatusText: undefined as string | undefined,
}));

vi.mock('../store', () => ({
  useStore: (selector: (s: unknown) => unknown) =>
    selector({
      config: { chatConfig: { workingStatusText: state.workingStatusText } },
      disabled: state.disabled,
      id: 'agent-a',
    }),
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (s: unknown) => unknown) =>
    selector({ updateAgentChatConfigById: state.updateChatConfig }),
}));

vi.mock('./WorkingStatusPreview', () => ({ default: () => null }));

describe('WorkingStatusText', () => {
  beforeEach(() => {
    state.disabled = false;
    state.updateChatConfig.mockReset();
    state.workingStatusText = undefined;
  });

  it('shows the default word as placeholder and saves the trimmed text on blur', () => {
    render(<WorkingStatusText />);
    const input = screen.getByPlaceholderText('settingOpening.workingStatusText.placeholder');

    fireEvent.change(input, { target: { value: '  写稿中 ' } });
    fireEvent.blur(input);

    expect(state.updateChatConfig).toHaveBeenCalledWith(
      'agent-a',
      { workingStatusText: '写稿中' },
      { rethrow: true },
    );
    expect((input as HTMLInputElement).value).toBe('写稿中');
  });

  it('clears back to the default with an empty value', () => {
    state.workingStatusText = '写稿中';
    render(<WorkingStatusText />);
    const input = screen.getByDisplayValue('写稿中');

    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });

    expect(state.updateChatConfig).toHaveBeenCalledWith(
      'agent-a',
      { workingStatusText: '' },
      { rethrow: true },
    );
  });

  it('saves several texts one separator style, without blanks and repeats', () => {
    render(<WorkingStatusText />);
    const input = screen.getByPlaceholderText('settingOpening.workingStatusText.placeholder');

    fireEvent.change(input, { target: { value: '写稿中｜ A/B 测试中 || 写稿中' } });
    fireEvent.blur(input);

    expect(state.updateChatConfig).toHaveBeenCalledWith(
      'agent-a',
      { workingStatusText: '写稿中 | A/B 测试中' },
      { rethrow: true },
    );
  });

  it('does not save an unchanged value or while disabled', () => {
    state.workingStatusText = '写稿中';
    const { unmount } = render(<WorkingStatusText />);
    fireEvent.blur(screen.getByDisplayValue('写稿中'));
    unmount();

    state.disabled = true;
    state.workingStatusText = undefined;
    render(<WorkingStatusText />);
    const input = screen.getByPlaceholderText('settingOpening.workingStatusText.placeholder');
    fireEvent.change(input, { target: { value: '写稿中' } });
    fireEvent.blur(input);

    expect(state.updateChatConfig).not.toHaveBeenCalled();
  });
});
