import { fireEvent, render, screen } from '@testing-library/react';
import { type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import Identities from './index';

const mocks = vi.hoisted(() => ({
  error: undefined as unknown,
  identities: [
    {
      capturedAt: new Date('2026-12-01T00:00:00Z'),
      createdAt: new Date('2026-12-01T00:00:00Z'),
      id: 'id-1',
    },
  ] as { capturedAt: Date; createdAt: Date; id: string }[],
  identitiesHasMore: true,
  identitiesInit: true,
  identitiesIsLoadingMore: false,
  identitiesLoadMoreError: undefined as unknown,
  identitiesMeta: { q: undefined, types: undefined } as { q?: string; types?: string[] },
  identitiesTotal: 12,
  isValidating: false,
  loadMoreIdentities: vi.fn(),
  revalidate: vi.fn(),
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('react-virtuoso', () => ({
  GroupedVirtuoso: ({ components }: { components?: { Footer?: () => ReactNode } }) => (
    <div data-testid="timeline-virtuoso">{components?.Footer?.()}</div>
  ),
  VirtuosoGrid: ({ components }: { components?: { Footer?: () => ReactNode } }) => (
    <div data-testid="grid-virtuoso">{components?.Footer?.()}</div>
  ),
}));
vi.mock('@/hooks/useQueryParam', () => ({
  useQueryState: () => [null, vi.fn()],
}));
vi.mock('@/hooks/useIsDark', () => ({
  useIsDark: () => false,
}));
vi.mock('@/utils/mobileSurface', () => ({
  isMobileSurface: () => false,
}));
vi.mock('@/features/NavHeader', () => ({
  default: ({ right }: { right?: ReactNode }) => <div>{right}</div>,
}));
vi.mock('@/features/WideScreenContainer', () => ({
  default: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/features/WideScreenContainer/WideScreenButton', () => ({
  default: () => null,
}));
vi.mock('@/routes/(main)/memory/features/ActionBar', () => ({
  default: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/routes/(main)/memory/features/FilterBar', () => ({
  default: () => null,
}));
vi.mock('../features/EditableModal', () => ({ default: () => null }));
vi.mock('../features/Loading', () => ({
  default: ({ viewMode }: { viewMode: string }) => (
    <div data-testid={`footer-loading-${viewMode}`} />
  ),
}));
vi.mock('../features/TimeLineView/useScrollParent', () => ({
  SCROLL_PARENT_ID: 'memory-scroll-parent',
  useScrollParent: () => undefined,
}));
vi.mock('../features/ViewModeSwitcher', () => ({
  default: ({
    onChange,
    value,
  }: {
    onChange: (mode: 'grid' | 'timeline') => void;
    value: string;
  }) => (
    <div>
      <button type="button" onClick={() => onChange('timeline')}>
        mode-timeline-{value}
      </button>
      <button type="button" onClick={() => onChange('grid')}>
        mode-grid-{value}
      </button>
    </div>
  ),
}));
vi.mock('@/components/AsyncError', () => ({
  default: ({ onRetry }: { onRetry?: () => void }) => (
    <button data-testid="load-more-retry" type="button" onClick={onRetry}>
      retry
    </button>
  ),
}));
vi.mock('./features/IdentityRightPanel', () => ({ default: () => null }));
vi.mock('./features/SegmentedBar', () => ({ default: () => null }));
vi.mock('./features/List/TimelineView/IdentityCard', () => ({ default: () => null }));
vi.mock('./features/List/GridView/IdentityCard', () => ({ default: () => null }));
vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ toggleRightPanel: vi.fn() }),
}));
vi.mock('@/store/userMemory', () => ({
  identitySelectors: {
    identitiesHasMore: () => mocks.identitiesHasMore,
    identitiesIsLoadingMore: () => mocks.identitiesIsLoadingMore,
    identitiesLoadMoreError: () => mocks.identitiesLoadMoreError,
    identitiesTotal: () => mocks.identitiesTotal,
    isIdentitiesInitialized: () => mocks.identitiesInit,
  },
  useUserMemoryStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      identities: mocks.identities,
      identitiesMeta: mocks.identitiesMeta,
      loadMoreIdentities: mocks.loadMoreIdentities,
      useFetchIdentities: () => ({
        error: mocks.error,
        isValidating: mocks.isValidating,
        revalidate: mocks.revalidate,
      }),
    }),
}));

describe('Memory Identities pagination footer during head revalidation', () => {
  beforeEach(() => {
    mocks.error = undefined;
    mocks.identitiesHasMore = true;
    mocks.identitiesInit = true;
    mocks.identitiesIsLoadingMore = false;
    mocks.identitiesLoadMoreError = undefined;
    mocks.isValidating = false;
    mocks.loadMoreIdentities.mockClear();
    mocks.revalidate.mockClear();
  });

  it.each(['timeline', 'grid'] as const)(
    'keeps loadMoreError visible without flashing footer loading during head revalidation in %s view',
    (mode) => {
      mocks.isValidating = true;
      mocks.identitiesIsLoadingMore = false;
      mocks.identitiesLoadMoreError = new Error('page 2 failed');

      render(<Identities />);
      if (mode === 'grid') {
        fireEvent.click(screen.getByText(/^mode-grid-/));
      }

      expect(screen.getByTestId('load-more-retry')).toBeInTheDocument();
      expect(screen.queryByTestId(`footer-loading-${mode}`)).toBeNull();
    },
  );

  it.each(['timeline', 'grid'] as const)(
    'still renders the footer loader when loadMoreIdentities is actually in flight in %s view',
    (mode) => {
      mocks.isValidating = false;
      mocks.identitiesIsLoadingMore = true;
      mocks.identitiesLoadMoreError = new Error('page 2 failed');

      render(<Identities />);
      if (mode === 'grid') {
        fireEvent.click(screen.getByText(/^mode-grid-/));
      }

      expect(screen.getByTestId(`footer-loading-${mode}`)).toBeInTheDocument();
      expect(screen.queryByTestId('load-more-retry')).toBeNull();
    },
  );
});
