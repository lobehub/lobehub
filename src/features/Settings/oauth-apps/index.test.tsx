import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import Page from './index';

vi.hoisted(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: vi.fn(() => null),
      removeItem: vi.fn(),
      setItem: vi.fn(),
    },
  });
});

const params = vi.hoisted(() => ({ value: {} as { sub?: string } }));

vi.mock('react-router', () => ({
  useParams: () => params.value,
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => null,
}));

vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => vi.fn(),
}));

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: { oauthApp: { create: { mutate: vi.fn() } } },
}));

vi.mock('@/features/Settings/features/SettingHeader', () => ({
  default: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

vi.mock('./features/CreateAppModal', () => ({
  createOAuthAppModal: vi.fn(),
}));

vi.mock('./features/useOAuthAppList', () => ({
  useOAuthAppList: () => ({ data: undefined }),
}));

vi.mock('./features/OAuthApps', () => ({
  default: () => <div>oauth-apps-page</div>,
}));

afterEach(() => {
  cleanup();
  params.value = {};
});

describe('OAuth Apps settings page', () => {
  it('renders the app list without any Labs preference', () => {
    render(<Page />);

    expect(screen.getByText('tab.oauthApps')).toBeDefined();
    expect(screen.getByText('oauth-apps-page')).toBeDefined();
  });

  it('renders the app page on a detail route', () => {
    params.value = { sub: 'app_1' };

    render(<Page />);

    expect(screen.getByText('oauth-apps-page')).toBeDefined();
  });
});
