/**
 * @vitest-environment happy-dom
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import DeleteKnowledgeBase from './index';

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  response: {} as { data?: { name: string }; error?: Error; isLoading?: boolean },
}));

vi.mock('react-i18next', () => ({
  Trans: ({ i18nKey }: { i18nKey: string }) => <>{i18nKey.split('.').at(-1)}</>,
  useTranslation: () => ({
    t: (key: string, values?: { name?: string }) =>
      [key.split('.').at(-1), values?.name].filter(Boolean).join(':'),
  }),
}));
vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // The real one needs the app's motion provider.
  Button: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
}));
vi.mock('@/components/LibIcon', () => ({ default: () => null }));
vi.mock('@/libs/swr', () => ({
  useClientDataSWR: () => ({ ...mocks.response, mutate: mocks.mutate }),
}));
vi.mock('@/services/knowledgeBase', () => ({ knowledgeBaseService: {} }));

const setup = () => {
  const onApprovalBlockedChange = vi.fn();
  render(
    <DeleteKnowledgeBase
      args={{ id: 'kb_1' }}
      messageId={'msg'}
      onApprovalBlockedChange={onApprovalBlockedChange}
    />,
  );
  return onApprovalBlockedChange;
};

describe('DeleteKnowledgeBase approval', () => {
  beforeEach(() => {
    mocks.response = {};
    mocks.mutate.mockReset();
  });
  afterEach(cleanup);

  it('names the library, says it is permanent and allows approval', () => {
    mocks.response = { data: { name: 'Product docs' } };
    const onBlocked = setup();

    expect(screen.getByText('title:Product docs')).toBeTruthy();
    expect(screen.getByText('desc')).toBeTruthy();
    expect(onBlocked).toHaveBeenLastCalledWith(false);
  });

  it('holds approval while the library is loading', () => {
    mocks.response = { isLoading: true };
    const onBlocked = setup();

    expect(onBlocked).toHaveBeenLastCalledWith(true);
    expect(screen.queryByText('unavailable')).toBeNull();
  });

  it.each([
    ['failed to load', { error: new Error('offline') }],
    ['no longer exists', {}],
  ])('holds approval and says so when the library %s', (_, response) => {
    mocks.response = response;
    const onBlocked = setup();

    expect(screen.getByText('unavailable')).toBeTruthy();
    expect(onBlocked).toHaveBeenLastCalledWith(true);
  });

  it('offers a retry only when loading failed', () => {
    mocks.response = {};
    setup();
    expect(screen.queryByText('retry')).toBeNull();
    cleanup();

    mocks.response = { error: new Error('offline') };
    setup();
    fireEvent.click(screen.getByText('retry'));
    expect(mocks.mutate).toHaveBeenCalledOnce();
  });
});
