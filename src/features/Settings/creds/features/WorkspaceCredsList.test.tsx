import { type UserCredSummary } from '@lobechat/types';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { type CredsApi } from './useCredsApi';
import WorkspaceCredsList from './WorkspaceCredsList';

vi.mock('@/layout/AuthProvider/MarketAuth', () => ({
  useMarketAuth: () => ({ session: { userInfo: { accountId: 1 } } }),
}));

vi.mock('@/hooks/usePermission', () => ({
  usePermission: () => ({ allowed: true, reason: '' }),
}));

vi.mock('@/libs/trpc/client', () => ({ lambdaClient: { market: { creds: {} } } }));

vi.mock('@/store/user', () => ({
  useUserStore: (selector: (s: unknown) => unknown) =>
    selector({ user: { avatar: 'me.png', fullName: 'Me' } }),
}));

const { createViewCredModal } = vi.hoisted(() => ({ createViewCredModal: vi.fn() }));
vi.mock('./ViewCredModal', () => ({ createViewCredModal }));

const cred = (overrides: Partial<UserCredSummary>): UserCredSummary =>
  ({
    createdAt: '2026-11-19T00:00:00.000Z',
    createdByAccountId: 1,
    id: 1,
    key: 'KEY',
    name: 'cred',
    ownerType: 'organization',
    type: 'kv-env',
    updatedAt: '2026-11-19T00:00:00.000Z',
    visibility: 'public',
    ...overrides,
  }) as UserCredSummary;

const credsApiWith = (rows: UserCredSummary[]) =>
  ({
    client: { delete: { mutate: vi.fn() } },
    query: {
      list: {
        useQuery: () => ({
          data: { data: rows },
          error: null,
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
    },
    setVisibility: vi.fn(),
  }) as unknown as CredsApi;

describe('WorkspaceCredsList', () => {
  it("shows each row's visibility and creator/owner avatar when profile metadata is present", () => {
    render(
      <WorkspaceCredsList
        credsApi={credsApiWith([
          cred({ id: 1, key: 'TEAM_TOKEN', name: 'Team token', visibility: 'public' }),
          cred({ id: 2, key: 'MY_TOKEN', name: 'My token', visibility: 'private' }),
          cred({
            createdByAccountId: 9,
            createdByAvatar: 'https://cdn.example.com/alice.png',
            createdByDisplayName: 'Alice',
            id: 3,
            key: 'ALICE_ORG',
            name: 'Alice org cred',
            visibility: 'public',
          }),
          cred({
            createdByAccountId: undefined,
            id: 4,
            key: 'LEGACY',
            name: 'Legacy',
            visibility: 'public',
          }),
          cred({
            createdByAccountId: undefined,
            id: 5,
            key: 'BOB_SHARED',
            name: 'Bob shared cred',
            ownerAccountId: 10,
            ownerAvatar: 'https://cdn.example.com/bob.png',
            ownerDisplayName: 'Bob',
            ownerType: 'user',
            visibility: 'public',
          }),
        ])}
      />,
    );

    // Visibility is an icon beside the name (team or lock), labelled for screen readers.
    const workspaceIcon = screen.getByTestId('cred-visibility-1');
    expect(workspaceIcon).toHaveAttribute('data-visibility', 'workspace');
    expect(workspaceIcon).toHaveAccessibleName('visibilityFilter.workspace');
    expect(workspaceIcon.parentElement).toHaveTextContent('Team token');
    expect(screen.getByTestId('cred-visibility-2')).toHaveAttribute('data-visibility', 'private');
    expect(screen.queryByText('visibilityFilter.workspace')).toBeNull();
    expect(screen.getByTestId('cred-author-1')).toBeInTheDocument();
    // Another member's workspace credential shows their avatar from Market creator profile.
    expect(screen.getByTestId('cred-author-3')).toBeInTheDocument();
    // Legacy workspace credential without a recorded creator omits the author avatar.
    expect(screen.queryByTestId('cred-author-4')).toBeNull();
    // Another member's shared personal credential shows their avatar from owner profile.
    expect(screen.getByTestId('cred-author-5')).toBeInTheDocument();
    // The row no longer carries a write-only tag or a private lock.
    expect(screen.queryByText('creds.writeOnly.tag')).toBeNull();
    expect(screen.queryByTestId('private-lock')).toBeNull();
  });

  it('explains write-only values in the detail instead of reading them', () => {
    render(
      <WorkspaceCredsList
        credsApi={credsApiWith([
          cred({ id: 1, key: 'TEAM_TOKEN', name: 'Team token', visibility: 'public' }),
          cred({ id: 2, key: 'MY_TOKEN', name: 'My token', visibility: 'private' }),
        ])}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Team token/ }));
    fireEvent.click(screen.getByRole('button', { name: /My token/ }));

    const [team, mine] = createViewCredModal.mock.calls.map((call) => call[0]);
    expect(team.canReadValues).toBe(false);
    expect(team.valuesHint).toBe('creds.writeOnly.tooltip');
    expect(mine.canReadValues).toBe(true);
    expect(mine.valuesHint).toBeUndefined();
    expect(mine.extraItems.map((item: { key: string }) => item.key)).toEqual([
      'visibility',
      'author',
    ]);
    createViewCredModal.mockClear();
  });

  it('opens the detail from the row, carrying its remove, edit and visibility actions', () => {
    render(
      <WorkspaceCredsList
        credsApi={credsApiWith([
          cred({ id: 2, key: 'MY_TOKEN', name: 'My token', visibility: 'private' }),
        ])}
      />,
    );

    // No "..." menu on the row any more: the row itself is the button.
    expect(screen.queryByTitle('more')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /My token/ }));

    expect(createViewCredModal).toHaveBeenCalledTimes(1);
    const props = createViewCredModal.mock.calls[0][0];
    expect(props.cred.id).toBe(2);
    expect(props.onDelete).toBeTypeOf('function');
    expect(props.onEdit).toBeTypeOf('function');
    expect(props.actions.map((action: { key: string }) => action.key)).toContain('publish');
  });

  it('omits type labels when uniform and groups by type only when multiple types mix', () => {
    const { rerender } = render(
      <WorkspaceCredsList
        credsApi={credsApiWith([
          cred({ description: 'First env', id: 1, key: 'A', name: 'A', type: 'kv-env' }),
          cred({ id: 2, key: 'B', name: 'B', type: 'kv-env' }),
        ])}
      />,
    );

    expect(screen.queryByText('creds.types.kv-env')).toBeNull();
    expect(screen.getByText('First env')).toBeInTheDocument();

    rerender(
      <WorkspaceCredsList
        credsApi={credsApiWith([
          cred({ description: 'First env', id: 1, key: 'A', name: 'A', type: 'kv-env' }),
          cred({ id: 3, key: 'GH', name: 'GitHub', oauthUsername: '@me', type: 'oauth' }),
        ])}
      />,
    );

    expect(screen.getAllByText('creds.types.kv-env')).toHaveLength(1);
    expect(screen.getAllByText('creds.types.oauth')).toHaveLength(1);
    expect(screen.getByText('@me')).toBeInTheDocument();
  });

  it('orders rows by updatedAt descending within flat and grouped views', () => {
    render(
      <WorkspaceCredsList
        credsApi={credsApiWith([
          cred({
            id: 1,
            key: 'a-oldest',
            name: 'Oldest env',
            type: 'kv-env',
            updatedAt: '2026-11-01T00:00:00.000Z',
          }),
          cred({
            id: 2,
            key: 'z-newest',
            name: 'Newest env',
            type: 'kv-env',
            updatedAt: '2026-11-20T00:00:00.000Z',
          }),
          cred({
            id: 3,
            key: 'a-oauth-old',
            name: 'Old OAuth',
            type: 'oauth',
            updatedAt: '2026-11-05T00:00:00.000Z',
          }),
          cred({
            id: 4,
            key: 'z-oauth-new',
            name: 'New OAuth',
            type: 'oauth',
            updatedAt: '2026-11-25T00:00:00.000Z',
          }),
        ])}
      />,
    );

    expect(
      screen.getAllByRole('button').map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Newest env', 'Oldest env', 'New OAuth', 'Old OAuth']);
  });
});
