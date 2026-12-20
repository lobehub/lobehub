// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LoopCompactionRange } from './LoopCompactionRange';

const scroll = vi.hoisted(() => vi.fn());
vi.mock('../store', () => ({ useConversationStore: () => scroll }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const range = {
  afterTokens: 30,
  beforeTokens: 100,
  firstMessageId: 'first',
  lastMessageId: 'last',
  messageCount: 10,
};

function CurrentLocation() {
  const { search } = useLocation();
  return <span>{search}</span>;
}

const mount = (threadId?: string) => {
  const close = vi.fn();
  const element = render(
    <MemoryRouter initialEntries={['/agent/a/topic?other=kept']}>
      <LoopCompactionRange
        context={{ agentId: 'a', topicId: 'topic', threadId }}
        range={range}
        onClose={close}
      />
      <CurrentLocation />
    </MemoryRouter>,
  );
  return { ...element, close };
};

afterEach(() => {
  cleanup();
  scroll.mockReset();
});

describe('original messages in a compacted range', () => {
  it.each(['first', 'last'] as const)(
    'reuses the main conversation paging link for %s',
    async (edge) => {
      const { getByRole, close, getByText } = mount();
      fireEvent.click(getByRole('button', { name: 'loop.compact.' + edge }));
      expect(close).toHaveBeenCalledOnce();
      expect(scroll).not.toHaveBeenCalled();
      await waitFor(() => expect(getByText('?other=kept&locate=' + edge)).toBeTruthy());
    },
  );

  it('keeps a branch jump scoped to the embedded list', () => {
    const { getByRole, getByText, close } = mount('branch');
    fireEvent.click(getByRole('button', { name: 'loop.compact.last' }));
    expect(close).toHaveBeenCalledOnce();
    expect(scroll).toHaveBeenCalledWith('last', { align: 'center', smooth: false });
    expect(getByText('?other=kept')).toBeTruthy();
  });
});
