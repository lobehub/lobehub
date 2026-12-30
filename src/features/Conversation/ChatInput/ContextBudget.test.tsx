// @vitest-environment happy-dom
import type { TurnContext } from '@lobechat/types';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Composition } from './ContextBudget';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/store/tool', () => ({ useToolStore: { getState: () => ({}) } }));
vi.mock('@/store/tool/selectors', () => ({
  toolSelectors: {
    getMetaById: (id: string) => () => (id === 'search' ? { title: 'Web search' } : undefined),
  },
}));
afterEach(cleanup);

const value = (sections: TurnContext['sections']): TurnContext => ({
  estimated: true,
  input: 0,
  model: 'm',
  provider: 'p',
  remaining: 0,
  reserved: 0,
  sections,
  window: 0,
});

describe('where the input goes', () => {
  it('opens a split source to show its parts, named for people', () => {
    const { container, getByRole, queryByText } = render(
      <Composition
        value={value([
          { estimated: true, id: 'history', label: 'Messages', tokens: 50 },
          {
            children: [
              { estimated: true, id: 'search', label: 'search', tokens: 30 },
              { estimated: true, id: 'files', label: 'files', tokens: 10 },
            ],
            estimated: true,
            id: 'tools',
            label: 'Tool definitions',
            tokens: 40,
          },
          {
            children: [
              {
                children: [
                  { estimated: true, id: 'pdf', label: 'pdf', tokens: 4 },
                  { estimated: true, id: 'other', label: 'other', tokens: 2 },
                ],
                estimated: true,
                id: 'SkillContextProvider',
                label: 'SkillContextProvider',
                tokens: 6,
              },
              { estimated: true, id: 'other', label: 'other', tokens: 4 },
            ],
            estimated: true,
            id: 'system',
            label: 'Instructions',
            tokens: 10,
          },
        ])}
      />,
    );
    expect(queryByText('Web search')).toBeNull();
    const tools = getByRole('button', { name: /section\.tools/ });
    expect(tools.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(tools);
    expect(tools.getAttribute('aria-expanded')).toBe('true');
    expect(queryByText('Web search')).toBeTruthy();
    expect(queryByText('files')).toBeTruthy();
    expect(container.textContent).toContain('75%');
    fireEvent.click(getByRole('button', { name: /section\.system/ }));
    expect(queryByText('turn.context.part.skills')).toBeTruthy();
    expect(queryByText('turn.context.other')).toBeTruthy();
    expect(queryByText('pdf')).toBeTruthy();
    expect(queryByText('turn.context.part.listing')).toBeTruthy();
  });

  it('names the memories apart from the conversation', () => {
    const { getByRole, queryByText } = render(
      <Composition
        value={value([
          {
            children: [
              { estimated: true, id: 'conversation', label: 'conversation', tokens: 80 },
              {
                estimated: true,
                id: 'UserMemoryInjector',
                label: 'UserMemoryInjector',
                tokens: 20,
              },
            ],
            estimated: true,
            id: 'history',
            label: 'Messages',
            tokens: 100,
          },
        ])}
      />,
    );
    fireEvent.click(getByRole('button', { name: /section\.history/ }));
    expect(queryByText('turn.context.part.conversation')).toBeTruthy();
    expect(queryByText('turn.context.part.memory')).toBeTruthy();
  });

  it('keeps a source without parts as a plain row', () => {
    const { queryByRole } = render(
      <Composition value={value([{ estimated: true, id: 'history', label: '', tokens: 5 }])} />,
    );
    expect(queryByRole('button')).toBeNull();
  });
});
