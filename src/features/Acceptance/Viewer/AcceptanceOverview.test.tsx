import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AcceptanceOverview } from './AcceptanceOverview';

const bundle = vi.hoisted(() => ({ current: undefined as unknown }));
const turnState = vi.hoisted(() => ({ current: null as number | null }));

vi.mock('./AcceptanceScope', () => ({
  useAcceptanceScope: () => ({ acceptanceId: 'acc-1', embedded: false }),
}));
vi.mock('./useAcceptanceBundle', () => ({
  useAcceptanceBundle: () => ({ data: bundle.current, mutate: vi.fn() }),
}));
vi.mock('./useAcceptanceTurn', () => ({ useAcceptanceTurn: () => ({ turn: turnState.current }) }));
vi.mock('./turnChecks', () => ({ checksForTurn: () => [] }));
vi.mock('./Comments/hooks', () => ({
  useAcceptanceComments: () => ({ items: [], threads: [] }),
}));
vi.mock('./Comments/discussionTimeline', () => ({ countDiscussionMessages: () => 0 }));
vi.mock('@/services/verify', () => ({ verifyService: { setAcceptanceVisibility: vi.fn() } }));
// Desktop renders from `app://renderer`; shared links must use the server origin instead.
vi.mock('@/hooks/useAppOrigin', () => ({ useAppOrigin: () => 'https://app.lobehub.com' }));

// Everything else in the page is out of scope here: the test is about which
// header controls the main SPA mounts, not how the record's body renders.
vi.mock('./Checks/AcceptanceCheckInventory', () => ({ default: () => null }));
vi.mock('./Checks/AcceptanceCheckOwnerToolbar', () => ({ default: () => null }));
vi.mock('./Comments/AcceptanceDiscussion', () => ({ default: () => null }));
vi.mock('./Comments/ReviewerApprovalBar', () => ({ default: () => null }));
vi.mock('./Comments/CollaborationRequestBanner', () => ({ default: () => null }));
vi.mock('./Conversation/AcceptanceOriginTopic', () => ({ default: () => null }));
vi.mock('./Evidence/AcceptanceResources', () => ({ default: () => null }));
vi.mock('./Flow/AcceptanceFlow', () => ({ AcceptanceFlow: () => null }));
vi.mock('./Focus/AcceptanceEnterFocus', () => ({ default: () => null }));
vi.mock('./Gate/GateReview', () => ({ default: () => null }));
vi.mock('./Header/AcceptanceGoal', () => ({ default: () => null }));
vi.mock('./Header/AcceptanceGoalEdit', () => ({ default: () => null }));
vi.mock('./Header/AcceptanceIdentity', () => ({ default: () => <div>identity-stub</div> }));
vi.mock('./Header/AcceptanceStatusControl', () => ({ default: () => null }));
vi.mock('./Header/AcceptanceTabs', () => ({
  default: ({ checkCount, resourceCount }: { checkCount: number; resourceCount: number }) => (
    <div
      data-check-count={checkCount}
      data-resource-count={resourceCount}
      data-testid="acceptance-tabs"
    />
  ),
}));
vi.mock('./Review/AcceptanceDecision', () => ({ default: () => null }));

const buildBundle = (overrides: {
  canReview: boolean;
  isOwner?: boolean;
  visibility: 'owner' | 'private' | 'public';
  workspaceId?: string;
}) => ({
  acceptance: {
    id: 'acc-1',
    visibility: overrides.visibility,
    workspaceId: overrides.workspaceId ?? null,
  },
  canReview: overrides.canReview,
  isOwner: overrides.isOwner ?? overrides.canReview,
  rounds: [],
  subject: { id: 'subject-1', type: 'task' },
});

const renderOverview = () =>
  render(
    <MemoryRouter>
      <AcceptanceOverview />
    </MemoryRouter>,
  );

beforeEach(() => {
  bundle.current = undefined;
  turnState.current = null;
});

afterEach(cleanup);

describe('AcceptanceOverview sharing', () => {
  it('mounts the share control for a viewer who can manage the acceptance', async () => {
    bundle.current = buildBundle({ canReview: true, visibility: 'private' });
    renderOverview();

    const share = screen.getByRole('button', { name: /acceptance\.share\.title/ });
    fireEvent.click(share);

    expect(await screen.findByText('acceptance.share.access.public')).toBeTruthy();
    expect(screen.getByText('report.actions.copyLink')).toBeTruthy();
  });

  it('copies the acceptance link under the app origin, not the page origin', async () => {
    bundle.current = buildBundle({ canReview: true, visibility: 'private' });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({ writeText } as unknown as Clipboard);
    renderOverview();

    fireEvent.click(screen.getByRole('button', { name: /acceptance\.share\.title/ }));
    fireEvent.click(await screen.findByText('report.actions.copyLink'));

    await vi.waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('https://app.lobehub.com/acceptance/acc-1'),
    );
  });

  it('offers a personal acceptance only-me and link access', async () => {
    bundle.current = buildBundle({ canReview: true, visibility: 'public' });
    renderOverview();

    fireEvent.click(screen.getByRole('button', { name: /acceptance\.share\.title/ }));

    expect(await screen.findByText('acceptance.share.access.owner')).toBeTruthy();
    expect(screen.getByText('acceptance.share.access.public')).toBeTruthy();
    expect(screen.queryByText('acceptance.share.access.workspace')).toBeNull();
  });

  it('lets the creator of a workspace acceptance keep it to themselves', async () => {
    bundle.current = buildBundle({ canReview: true, visibility: 'private', workspaceId: 'ws-1' });
    renderOverview();

    fireEvent.click(screen.getByRole('button', { name: /acceptance\.share\.title/ }));

    expect(await screen.findByText('acceptance.share.access.owner')).toBeTruthy();
    expect(screen.getByText('acceptance.share.access.workspace')).toBeTruthy();
    expect(screen.getByText('acceptance.share.access.public')).toBeTruthy();
  });

  it('does not let a teammate hide a workspace acceptance from the team', async () => {
    bundle.current = buildBundle({
      canReview: true,
      isOwner: false,
      visibility: 'private',
      workspaceId: 'ws-1',
    });
    renderOverview();

    fireEvent.click(screen.getByRole('button', { name: /acceptance\.share\.title/ }));

    expect(await screen.findByText('acceptance.share.access.workspace')).toBeTruthy();
    expect(screen.queryByText('acceptance.share.access.owner')).toBeNull();
  });

  it('shows no share control to a viewer who cannot manage the acceptance', () => {
    bundle.current = buildBundle({ canReview: false, visibility: 'public' });
    renderOverview();

    expect(screen.getByText('identity-stub')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /acceptance\.share\.title/ })).toBeNull();
  });
});

describe('AcceptanceOverview resourceCount by turn', () => {
  const fileEvidence = (id: string, type: 'screenshot' | 'video', fileId = `file-${id}`) => ({
    fileId,
    fileUrl: `https://files.test/${fileId}`,
    id,
    type,
  });

  const multiRoundBundle = () => ({
    ...buildBundle({ canReview: false, visibility: 'public' }),
    checks: [
      {
        evidence: [fileEvidence('s1-r2', 'screenshot', 'file-s1'), fileEvidence('v2', 'video')],
        id: 'check-1',
        resultRound: 2,
        seq: 1,
        timeline: [
          {
            evidence: [
              fileEvidence('s1', 'screenshot'),
              fileEvidence('s2', 'screenshot'),
              { content: 'inline-only', fileId: null, fileUrl: null, id: 'txt-1', type: 'text' },
            ],
            roundIndex: 1,
          },
          {
            evidence: [fileEvidence('s1-r2', 'screenshot', 'file-s1'), fileEvidence('v2', 'video')],
            roundIndex: 2,
          },
        ],
        title: 'Check 1',
      },
      {
        evidence: [fileEvidence('s3', 'screenshot')],
        id: 'check-2',
        resultRound: 3,
        seq: 2,
        timeline: [{ evidence: [fileEvidence('s3', 'screenshot')], roundIndex: 3 }],
        title: 'Check 2',
      },
    ],
  });

  it.each([
    { expected: '4', label: 'all rounds when turn is null', turn: null },
    { expected: '2', label: 'round 1 files only', turn: 1 },
    { expected: '2', label: 'round 2 files including carried fileId', turn: 2 },
    { expected: '1', label: 'round 3 files only', turn: 3 },
    { expected: '0', label: 'zero files for a round without resources', turn: 4 },
  ])('counts $label ($expected)', ({ expected, turn }) => {
    bundle.current = multiRoundBundle();
    turnState.current = turn;

    renderOverview();

    expect(screen.getByTestId('acceptance-tabs').getAttribute('data-resource-count')).toBe(
      expected,
    );
  });
});
