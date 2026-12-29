import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mcpAppActions } from '@/store/mcpApp/action';
import { type McpLinkApp, useMcpAppStore } from '@/store/mcpApp/store';

import { openAppLink } from './openAppLink';

const mocks = vi.hoisted(() => ({ openSidebar: vi.fn(), openEntry: vi.fn() }));

vi.mock('@/store/serverConfig', () => ({
  getServerConfigStoreState: () => ({}),
  serverConfigSelectors: { enableMcpApps: () => true },
}));
vi.mock('@/store/global', () => ({
  useGlobalStore: { getState: () => ({ openWorkingSidebar: mocks.openSidebar }) },
}));
vi.mock('./openEntrypoint', () => ({ openMcpAppEntrypoint: mocks.openEntry }));

const app: McpLinkApp = {
  call: { agentId: 'agt', id: 'scope:tab', identifier: 'docs', toolName: 'open', topicId: 'tpc' },
  prefixes: ['https://docs.example.com/a/'],
  tab: 'tab',
};
const LINK = 'https://docs.example.com/a/one';
const link = () => useMcpAppStore.getState().links['scope:tab'];

beforeEach(() => {
  mcpAppActions.reset();
  mocks.openSidebar.mockReset();
  mocks.openEntry.mockReset();
});

describe('openAppLink', () => {
  it('leaves a link no app of the conversation declares', () => {
    expect(openAppLink(LINK)).toBe(false);
    mcpAppActions.setLinkApps([app]);
    expect(openAppLink('https://docs.example.com/b/one')).toBe(false);
    expect(mocks.openSidebar).not.toHaveBeenCalled();
    expect(mocks.openEntry).not.toHaveBeenCalled();
  });

  it('opens the app in its tab and hands it the link', async () => {
    mcpAppActions.setLinkApps([app]);

    expect(openAppLink(LINK)).toBe(true);

    expect(mocks.openSidebar).toHaveBeenCalledWith('tab');
    expect(link()).toEqual({ id: 1, url: LINK });
    await vi.waitFor(() => expect(mocks.openEntry).toHaveBeenCalledWith(app.call));
  });

  it('moves an app that is already open to the link, without calling its tool again', async () => {
    mcpAppActions.setLinkApps([app]);
    const request = mcpAppActions.startEntry('scope:tab');
    mcpAppActions.settleEntry('scope:tab', request, { content: '' } as never);

    openAppLink(LINK);
    openAppLink(LINK);

    expect(link()).toEqual({ id: 2, url: LINK });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.openEntry).not.toHaveBeenCalled();
  });

  it('forgets the link with the tab that showed it', () => {
    mcpAppActions.setLinkApps([app]);
    mcpAppActions.startEntry('scope:tab');
    openAppLink(LINK);
    mcpAppActions.forgetEntries(['scope:tab']);
    expect(link()).toBeUndefined();
  });
});
