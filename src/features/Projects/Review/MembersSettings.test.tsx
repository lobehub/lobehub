import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MembersSettings } from './MembersSettings';

const mocks = vi.hoisted(() => ({
  confirmModal: vi.fn(),
  data: undefined as unknown,
  forbidden: false,
  listTransferCandidates: vi.fn(),
  openTransfer: vi.fn(),
  toastInfo: vi.fn(),
  mutate: vi.fn(),
  removeMember: vi.fn(),
}));

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  confirmModal: mocks.confirmModal,
  toast: { error: vi.fn(), info: mocks.toastInfo, success: vi.fn() },
}));

vi.mock('./TransferProjectModal', () => ({ openTransferProjectModal: mocks.openTransfer }));

vi.mock('@/services/projectReview', () => ({
  projectReviewService: {
    listTransferCandidates: mocks.listTransferCandidates,
    removeMember: mocks.removeMember,
    setMemberRole: vi.fn(),
  },
}));

vi.mock('@/store/project', () => ({
  useProjectStore: (selector: (s: unknown) => unknown) => selector({ transferProject: vi.fn() }),
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

vi.mock('./useProjectReview', () => ({
  isCreatorTransferFirst: () => false,
  isForbidden: () => mocks.forbidden,
  isPrivateTransfer: () => false,
  useProjectMembers: () => ({
    data: mocks.forbidden ? undefined : mocks.data,
    error: mocks.forbidden ? new Error('forbidden') : undefined,
    mutate: mocks.mutate,
  }),
}));

vi.mock('../ProjectCreator', () => ({
  default: ({ actions, userId }: { actions?: ReactNode; userId: string }) => (
    <div data-testid="creator-row">
      {userId}
      {actions}
    </div>
  ),
}));

vi.mock('./MemberRow', () => ({
  MemberRow: ({
    isCreator,
    member,
    onRemove,
  }: {
    isCreator?: boolean;
    member: { userId: string };
    onRemove: () => void;
  }) => (
    <div data-creator={String(!!isCreator)} data-testid="member-row">
      {member.userId}
      <button onClick={onRemove}>remove {member.userId}</button>
    </div>
  ),
}));

vi.mock('@/store/user', () => ({
  useUserStore: (selector: (s: unknown) => unknown) => selector({ user: { id: 'user_me' } }),
}));

const project = {
  createdAt: new Date('2026-10-01T08:00:00Z'),
  id: 'proj_1',
  userId: 'user_creator',
  visibility: 'public' as 'public' | 'private',
};

beforeEach(() => {
  mocks.data = undefined;
  mocks.forbidden = false;
  vi.clearAllMocks();
});

describe('MembersSettings', () => {
  it('lists the creator in a personal project, above the workspace-only note', () => {
    mocks.data = { workspaceId: null };

    render(<MembersSettings project={project} />);

    expect(screen.getByTestId('creator-row')).toHaveTextContent('user_creator');
    expect(screen.getByText('review.members.workspaceOnly')).toBeInTheDocument();
  });

  it('lists the creator first when they have no project role', () => {
    mocks.data = {
      availableMembers: [],
      members: [{ id: 'm1', role: 'reviewer', userId: 'user_other' }],
      workspaceId: 'ws_1',
    };

    render(<MembersSettings project={project} />);

    expect(screen.getByTestId('creator-row')).toBeInTheDocument();
    expect(screen.getByTestId('member-row')).toHaveAttribute('data-creator', 'false');
  });

  it('tags the creator on their role row instead of listing them twice', () => {
    mocks.data = {
      availableMembers: [],
      members: [{ id: 'm1', role: 'reviewer', userId: 'user_creator' }],
      workspaceId: 'ws_1',
    };

    render(<MembersSettings project={project} />);

    expect(screen.queryByTestId('creator-row')).toBeNull();
    expect(screen.getByTestId('member-row')).toHaveAttribute('data-creator', 'true');
  });

  it('guides to a transfer instead of removing a creator who left', () => {
    mocks.data = { availableMembers: [], creatorLeft: true, members: [], workspaceId: 'ws_1' };

    render(<MembersSettings project={project} />);
    fireEvent.click(screen.getByRole('button', { name: 'review.members.remove' }));

    expect(mocks.confirmModal).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'review.transfer.creatorFirstTitle' }),
    );
    expect(mocks.removeMember).not.toHaveBeenCalled();
  });

  it('offers no removal while the creator is still in the workspace', () => {
    mocks.data = { availableMembers: [], creatorLeft: false, members: [], workspaceId: 'ws_1' };

    render(<MembersSettings project={project} />);

    expect(screen.queryByRole('button', { name: 'review.members.remove' })).toBeNull();
  });

  it('removes a member who left once confirmed, then refreshes the list', async () => {
    mocks.data = {
      availableMembers: [],
      creatorLeft: false,
      members: [{ id: 'm1', left: true, role: 'member', user: null, userId: 'user_gone' }],
      workspaceId: 'ws_1',
    };

    render(<MembersSettings project={project} />);
    fireEvent.click(screen.getByRole('button', { name: 'remove user_gone' }));

    const [options] = mocks.confirmModal.mock.calls[0];
    expect(options.title).toBe('review.members.removeConfirmTitle');
    await options.onOk();
    expect(mocks.removeMember).toHaveBeenCalledWith('proj_1', 'user_gone');
    expect(mocks.mutate).toHaveBeenCalled();
  });

  it('asks to make a private project public instead of opening the transfer', () => {
    mocks.data = { availableMembers: [], creatorLeft: false, members: [], workspaceId: 'ws_1' };

    render(<MembersSettings project={{ ...project, visibility: 'private' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'review.transfer.title' }));

    expect(mocks.toastInfo).toHaveBeenCalledWith('review.transfer.privateBlocked');
    expect(mocks.openTransfer).not.toHaveBeenCalled();
  });

  it('opens the transfer picker for a public project', () => {
    mocks.data = { availableMembers: [], creatorLeft: false, members: [], workspaceId: 'ws_1' };

    render(<MembersSettings project={project} />);
    fireEvent.click(screen.getByRole('button', { name: 'review.transfer.title' }));

    expect(mocks.openTransfer).toHaveBeenCalled();
  });

  it('lets a creator without the admin role hand over the project from the forbidden state', async () => {
    mocks.forbidden = true;
    mocks.listTransferCandidates.mockResolvedValue([{ name: 'Sam', userId: 'user_sam' }]);

    render(<MembersSettings project={{ ...project, userId: 'user_me' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'review.transfer.title' }));

    await waitFor(() =>
      expect(mocks.openTransfer).toHaveBeenCalledWith(
        expect.objectContaining({ candidates: [{ name: 'Sam', userId: 'user_sam' }] }),
      ),
    );
    expect(mocks.listTransferCandidates).toHaveBeenCalledWith('proj_1');
  });

  it('keeps the forbidden state for anyone else', () => {
    mocks.forbidden = true;

    render(<MembersSettings project={project} />);

    expect(screen.getByText('review.accessForbidden')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'review.transfer.title' })).toBeNull();
  });
});
