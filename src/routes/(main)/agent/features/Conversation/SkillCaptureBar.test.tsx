import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import SkillCaptureBar from './SkillCaptureBar';

const mocks = vi.hoisted(() => ({
  captureSkill: vi.fn(),
  dismissSkillCapture: vi.fn(),
  navigate: vi.fn(),
  telemetry: true,
  track: vi.fn(),
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/libs/analytics/client', () => ({ analyticsClient: { track: mocks.track } }));
vi.mock('@/store/user', () => ({ getUserStoreState: () => ({}) }));
vi.mock('@/store/user/selectors', () => ({
  userGeneralSettingsSelectors: { telemetry: () => mocks.telemetry },
}));
vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => mocks.navigate,
}));
vi.mock('@/services/agentSignal', () => ({
  agentSignalService: {
    captureSkill: mocks.captureSkill,
    dismissSkillCapture: mocks.dismissSkillCapture,
  },
}));
vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: unknown) => unknown) =>
    selector({ openThreadInPortal: vi.fn(), refreshThreads: vi.fn() }),
}));

const offer = { eligible: true, tools: ['excel/read', 'excel/write'], topicCount: 3 };
const withState = (state: Record<string, unknown>) => ({
  eligible: false,
  state: { at: '2026-12-23T00:00:00.000Z', toolKeys: [], ...state },
  tools: [],
  topicCount: 0,
});

const renderBar = (topicId: string, suggestion: unknown = offer) =>
  render(
    <SkillCaptureBar
      agentId={'agent-1'}
      mutate={vi.fn() as never}
      suggestion={suggestion as never}
      topicId={topicId}
    />,
  );

/** Observers of the mounted bars, so a test decides when the offer scrolls into view. */
const observers = new Set<(entries: { isIntersecting: boolean }[]) => void>();

class IntersectionObserverStub {
  private readonly callback: (entries: { isIntersecting: boolean }[]) => void;

  constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
    this.callback = callback;
  }

  disconnect = () => observers.delete(this.callback);
  observe = () => observers.add(this.callback);
}

const reportVisibility = (isIntersecting: boolean) => {
  for (const callback of observers) callback([{ isIntersecting }]);
};

const eventsNamed = (name: string) =>
  mocks.track.mock.calls.map(([event]) => event).filter((event) => event.name === name);

describe('SkillCaptureBar analytics', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('IntersectionObserver', IntersectionObserverStub);
    observers.clear();
    mocks.telemetry = true;
    mocks.captureSkill.mockResolvedValue(withState({ status: 'running' }).state);
    mocks.dismissSkillCapture.mockResolvedValue(withState({ status: 'dismissed' }).state);
  });

  /** The bar unmounts while a reply generates; the click rate needs one count per offer. */
  it('counts an offer once per topic, however often the bar remounts', () => {
    for (const topicId of ['t-once', 't-once', 't-other']) {
      const { unmount } = renderBar(topicId);
      reportVisibility(true);
      unmount();
    }

    expect(eventsNamed('skill_capture_offer_shown')).toEqual([
      {
        name: 'skill_capture_offer_shown',
        properties: { spm: 'chat.skill_capture.offer.shown', topic_count: 3 },
      },
      expect.anything(),
    ]);
  });

  it.each(['running', 'done', 'failed'])('does not count a %s state as an offer', (status) => {
    renderBar(`t-${status}`, withState({ status }));
    reportVisibility(true);

    expect(eventsNamed('skill_capture_offer_shown')).toEqual([]);
  });

  /** The virtualized list mounts the footer before it is scrolled to. */
  it('counts an offer only once it scrolls into view', () => {
    renderBar('t-offscreen');
    reportVisibility(false);
    expect(eventsNamed('skill_capture_offer_shown')).toEqual([]);

    reportVisibility(true);
    expect(eventsNamed('skill_capture_offer_shown')).toHaveLength(1);
  });

  it('sends nothing when the user turned telemetry off, and still saves', async () => {
    mocks.telemetry = false;
    renderBar('t-opt-out');
    reportVisibility(true);
    fireEvent.click(screen.getByText('skillCapture.save'));

    await waitFor(() => expect(mocks.captureSkill).toHaveBeenCalledOnce());
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it('tracks save, retry and dismiss apart', async () => {
    const first = renderBar('t-save');
    fireEvent.click(screen.getByText('skillCapture.save'));
    await waitFor(() => expect(mocks.captureSkill).toHaveBeenCalledOnce());
    first.unmount();

    const failed = renderBar('t-save', withState({ status: 'failed' }));
    fireEvent.click(screen.getByText('skillCapture.retry'));
    await waitFor(() => expect(mocks.captureSkill).toHaveBeenCalledTimes(2));
    failed.unmount();

    renderBar('t-dismiss');
    fireEvent.click(screen.getByText('skillCapture.dismiss'));
    await waitFor(() => expect(mocks.dismissSkillCapture).toHaveBeenCalledOnce());

    expect(
      eventsNamed('skill_capture_save_clicked').map((event) => event.properties.retry),
    ).toEqual([false, true]);
    expect(eventsNamed('skill_capture_dismissed')).toHaveLength(1);
    expect(eventsNamed('skill_capture_save_failed')).toHaveLength(0);
  });

  it('tracks a save the server refused', async () => {
    mocks.captureSkill.mockRejectedValue(new Error('refused'));
    renderBar('t-refused');
    fireEvent.click(screen.getByText('skillCapture.save'));

    await waitFor(() => expect(eventsNamed('skill_capture_save_failed')).toHaveLength(1));
  });

  it('still saves when tracking throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.track.mockImplementation(() => {
      throw new Error('blocked');
    });
    renderBar('t-blocked');
    fireEvent.click(screen.getByText('skillCapture.save'));

    await waitFor(() => expect(mocks.captureSkill).toHaveBeenCalledOnce());
    mocks.track.mockReset();
  });

  it('tracks opening the saved skill', () => {
    renderBar('t-view', withState({ skillDocumentId: 'doc-1', skillTitle: 'X', status: 'done' }));
    fireEvent.click(screen.getByText('skillCapture.view'));

    expect(eventsNamed('skill_capture_view_clicked')).toHaveLength(1);
    expect(mocks.navigate).toHaveBeenCalledWith('/agent/agent-1/skills');
  });
});
