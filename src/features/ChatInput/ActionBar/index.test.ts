/**
 * @vitest-environment happy-dom
 */
import { render, screen } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filterChatOnlyActions } from './filterChatOnlyActions';
import Token from './Token/TokenTag';

const tokenMocks = vi.hoisted(() => ({
  useTokenBreakdown: vi.fn(),
}));

vi.mock('@lobehub/ui/chat', () => ({
  TokenTag: ({ value }: { value: number }) =>
    createElement('div', { 'data-testid': 'token-tag' }, value),
}));

vi.mock('./components/ActionPopover', () => ({
  default: ({ children, content }: { children?: ReactNode; content?: ReactNode }) =>
    createElement('div', {}, children, content),
}));

// The details reuse the rows of the `/context` panel; check what they are given.
vi.mock('@/features/Conversation/ChatInput/ContextBudget', () => ({
  Composition: ({ value }: { value: { sections: { id: string; tokens: number }[] } }) =>
    createElement(
      'div',
      { 'data-testid': 'composition' },
      value.sections.map(({ id, tokens }) => `${id}:${tokens}`).join(','),
    ),
  number: (n: number) => String(n),
  WindowBar: ({ value }: { value: { window: number } }) =>
    createElement('div', { 'data-testid': 'window-bar' }, value.window),
}));

vi.mock('./Token/useTokenBreakdown', () => ({
  useTokenBreakdown: tokenMocks.useTokenBreakdown,
}));

beforeEach(() => {
  tokenMocks.useTokenBreakdown.mockReset();
});

describe('filterChatOnlyActions', () => {
  it('keeps attachments, formatting, and chat operations while hiding configuration actions', () => {
    expect(
      filterChatOnlyActions([
        'model',
        'search',
        'memory',
        'fileUpload',
        'tools',
        'voiceDictation',
        '---',
        ['typo', 'params', 'clear'],
      ]),
    ).toEqual(['model', 'fileUpload', 'voiceDictation', '---', ['typo', 'clear']]);
  });

  it('keeps the model chip for chat-only members', () => {
    expect(filterChatOnlyActions(['model', 'plus'])).toEqual(['model', 'plus']);
  });
});

describe('Context window token', () => {
  it('reuses the settled tag breakdown when rendering details', () => {
    tokenMocks.useTokenBreakdown
      .mockReturnValueOnce({
        chatsToken: 3000,
        fileContextToken: 0,
        maxTokens: 8000,
        reasoningToken: 0,
        systemToken: 1500,
        toolCallsToken: 500,
        toolsToken: 1000,
        totalToken: 6000,
      })
      .mockReturnValue({
        chatsToken: 0,
        historySummaryToken: 0,
        maxTokens: 8000,
        systemRoleToken: 0,
        toolsToken: 0,
        totalToken: 0,
      });

    render(createElement(Token));

    expect(tokenMocks.useTokenBreakdown).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('token-tag')).toHaveTextContent('6000');
    expect(screen.getByTestId('window-bar')).toHaveTextContent('8000');
    // The per-source breakdown is shown to every user, not only Advanced Tools,
    // under the names the `/context` panel uses.
    expect(screen.getByTestId('composition')).toHaveTextContent(
      'system:1500,tools:1000,history:3000,files:0,calls:500,reasoning:0',
    );
  });

  it('stays out of the composer until half the context window is used', () => {
    tokenMocks.useTokenBreakdown.mockReturnValue({
      chatsToken: 1000,
      maxTokens: 8000,
      totalToken: 4000,
    });

    render(createElement(Token));

    expect(screen.queryByTestId('token-tag')).not.toBeInTheDocument();
  });
});
