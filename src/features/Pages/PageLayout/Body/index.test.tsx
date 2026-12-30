import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import Body from './index';

const mocks = vi.hoisted(() => ({
  error: undefined as unknown,
  filteredDocumentsCount: 0,
  isPageListInit: false,
  isValidating: false,
  revalidate: vi.fn(),
  searchKeywords: '',
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/features/DocumentCountLimitBanner', () => ({
  DocumentCountLimitBanner: () => null,
}));
vi.mock('@/features/NavPanel/components/SkeletonList', () => ({
  default: () => <div data-testid="pages-skeleton-list" />,
}));
vi.mock('@/features/PageEmpty', () => ({
  default: () => <div data-testid="pages-empty" />,
}));
vi.mock('@/store/user', () => ({
  useUserStore: () => undefined,
}));
vi.mock('@/store/page', () => ({
  pageActions: {
    closeAllPagesDrawer: vi.fn(),
    useFetchDocuments: () => ({
      error: mocks.error,
      isValidating: mocks.isValidating,
      revalidate: mocks.revalidate,
    }),
  },
  pageSelectors: {
    filteredDocumentsCount: () => mocks.filteredDocumentsCount,
    isPageListInit: () => mocks.isPageListInit,
  },
  usePageStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      allPagesDrawerOpen: false,
      searchKeywords: mocks.searchKeywords,
    }),
}));
vi.mock('./Actions', () => ({ default: () => null }));
vi.mock('./AllPagesDrawer', () => ({ default: () => null }));
vi.mock('./List', () => ({ default: () => <div data-testid="pages-list" /> }));
vi.mock('./useDropdownMenu', () => ({ useDropdownMenu: () => [] }));

describe('Pages PageLayout Body', () => {
  beforeEach(() => {
    mocks.error = undefined;
    mocks.filteredDocumentsCount = 0;
    mocks.isPageListInit = false;
    mocks.isValidating = false;
    mocks.searchKeywords = '';
    mocks.revalidate.mockClear();
  });

  it('shows only the skeleton list without a header spinner on cold cache miss', () => {
    mocks.isPageListInit = false;
    mocks.isValidating = true;

    const { container } = render(<Body />);

    expect(screen.getByTestId('pages-skeleton-list')).toBeInTheDocument();
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('keeps the list visible and shows the header spinner when revalidating an initialized list', () => {
    mocks.isPageListInit = true;
    mocks.isValidating = true;
    mocks.filteredDocumentsCount = 2;

    const { container } = render(<Body />);

    expect(screen.getByTestId('pages-list')).toBeInTheDocument();
    expect(screen.queryByTestId('pages-skeleton-list')).toBeNull();
    expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument();
  });
});
