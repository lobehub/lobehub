import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openTabFromPage } from './openTabFromPage';

const { listPages, navigate, openWorkingSidebar, chatState } = vi.hoisted(() => ({
  chatState: { activeTopicId: 'tpc_a' as string | undefined },
  listPages: vi.fn(),
  navigate: vi.fn(),
  openWorkingSidebar: vi.fn(),
}));

vi.mock('@/services/electron/browserSidebar', () => ({
  electronBrowserSidebarService: { listPages, navigate },
}));
vi.mock('@/services/electron/browserWebviewRegistry', () => ({
  browserWebviewRegistry: { ensure: async () => undefined, release: vi.fn() },
}));
vi.mock('@/store/chat', () => ({ useChatStore: { getState: () => chatState } }));
vi.mock('@/store/global', () => ({
  useGlobalStore: { getState: () => ({ openWorkingSidebar }) },
}));

describe('openTabFromPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    chatState.activeTopicId = 'tpc_a';
    navigate.mockResolvedValue({ success: true });
  });

  const openFromTopicA = () =>
    openTabFromPage({ openerSessionId: 'topic:tpc_a', url: 'https://b.example' });

  it('brings the new tab into view while its conversation is on screen', async () => {
    listPages.mockResolvedValue([{ sessionId: 'topic:tpc_a' }]);

    await openFromTopicA();

    expect(openWorkingSidebar).toHaveBeenCalledWith(expect.stringMatching(/^browser:\w{8}$/));
  });

  it('leaves the sidebar alone when the user switched conversations meanwhile', async () => {
    let finishList!: (pages: unknown[]) => void;
    listPages.mockReturnValue(new Promise((resolve) => (finishList = resolve)));

    const opening = openFromTopicA();
    chatState.activeTopicId = 'tpc_b';
    finishList([{ sessionId: 'topic:tpc_a' }]);
    await opening;

    expect(openWorkingSidebar).not.toHaveBeenCalled();
  });
});
