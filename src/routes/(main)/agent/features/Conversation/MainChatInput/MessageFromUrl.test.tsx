import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildAgentSendMessagePath,
  URL_MESSAGE_SEND_TTL_MS,
} from '@/features/Conversation/utils/urlMessageSend';

import MessageFromUrl from './MessageFromUrl';

const mocks = vi.hoisted(() => ({
  canUseResource: true,
  editor: null as null | { focus: ReturnType<typeof vi.fn>; setDocument: ReturnType<typeof vi.fn> },
  params: {} as { aid?: string; topicId?: string },
  pathname: '/agent/agt_inbox',
  searchParams: new URLSearchParams(),
  sendMessage: vi.fn(),
  setSearchParams: vi.fn(),
  updateInputMessage: vi.fn(),
}));

vi.mock('react-router', () => ({
  useLocation: () => ({ pathname: mocks.pathname }),
  useParams: () => mocks.params,
  useSearchParams: () => [mocks.searchParams, mocks.setSearchParams],
}));

vi.mock('@/features/Conversation', () => ({
  useConversationStore: (selector: (s: unknown) => unknown) =>
    selector({
      context: { agentId: 'agt_inbox', topicId: undefined },
      editor: mocks.editor,
      messagesInit: true,
      sendMessage: mocks.sendMessage,
      updateInputMessage: mocks.updateInputMessage,
    }),
}));

vi.mock('@/features/Conversation/hooks/useConversationResourceAccess', () => ({
  useConversationResourceAccess: () => ({
    canUseResource: mocks.canUseResource,
    isAccessLoading: false,
  }),
}));

vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ allowed: true }) }));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (s: unknown) => unknown) =>
    selector({
      builtinAgentIdMap: { inbox: 'agt_inbox' },
      useResolveAgentSlug: () => {},
    }),
}));

vi.mock('@/store/agent/selectors', () => ({
  agentByIdSelectors: {},
  agentSelectors: {
    getAgentIdBySlug: () => () => undefined,
    isAgentConfigLoading: () => false,
    isAgentSlugConfirmed: () => () => false,
  },
  builtinAgentSelectors: {
    getBuiltinAgentId: (slug: string) => (s: { builtinAgentIdMap?: Record<string, string> }) =>
      s.builtinAgentIdMap?.[slug],
  },
}));

vi.mock('@/features/Electron/ScreenCapture/overlayDispatchStore', () => ({
  useOverlayDispatchStore: (selector: (s: unknown) => unknown) =>
    selector({ clearPendingDispatch: vi.fn(), pendingDispatch: null }),
}));

vi.mock('@/features/Electron/ScreenCapture/overlayCaptureUploadPool', () => ({
  overlayCaptureUploadPool: { get: vi.fn(), remove: vi.fn() },
}));

vi.mock('@/features/Electron/ScreenCapture/overlayDispatch', () => ({
  canConsumePendingOverlayDispatch: () => false,
}));

describe('MessageFromUrl (agent)', () => {
  beforeEach(() => {
    mocks.canUseResource = true;
    mocks.editor = { focus: vi.fn(), setDocument: vi.fn() };
    mocks.params = {};
    mocks.pathname = '/agent/agt_inbox';
    mocks.sendMessage.mockClear();
    mocks.setSearchParams.mockClear();
    mocks.updateInputMessage.mockClear();
  });

  it('only fills the composer for a ?message= link the app did not open', () => {
    mocks.searchParams = new URLSearchParams({ message: 'hello from a link' });

    render(<MessageFromUrl />);

    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(mocks.editor!.setDocument).toHaveBeenCalledWith('markdown', 'hello from a link');
    expect(mocks.updateInputMessage).toHaveBeenCalledWith('hello from a link');
    expect(mocks.setSearchParams).toHaveBeenCalledTimes(1);
  });

  it('waits for the editor before consuming a fill-only message', () => {
    mocks.editor = null;
    mocks.searchParams = new URLSearchParams({ message: 'wait for me' });

    render(<MessageFromUrl />);

    expect(mocks.setSearchParams).not.toHaveBeenCalled();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const openPath = (path: string) => {
    mocks.searchParams = new URL(path, 'https://app.test').searchParams;
  };

  it('sends a message the app opened through buildAgentSendMessagePath, once', () => {
    openPath(buildAgentSendMessagePath('agt_inbox', 'ask from cmd+k'));

    render(<MessageFromUrl />);

    expect(mocks.sendMessage).toHaveBeenCalledWith({ message: 'ask from cmd+k' });
    expect(mocks.editor!.setDocument).not.toHaveBeenCalled();

    // The mark is one-shot: the same URL opened again only fills the composer.
    mocks.sendMessage.mockClear();
    render(<MessageFromUrl />);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(mocks.editor!.setDocument).toHaveBeenCalledWith('markdown', 'ask from cmd+k');
  });

  it('does not send when the mark was made for another agent', () => {
    // A navigation to another agent that never arrived leaves its mark behind.
    buildAgentSendMessagePath('agt_other', 'same text');
    mocks.searchParams = new URLSearchParams({ message: 'same text' });

    render(<MessageFromUrl />);

    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(mocks.editor!.setDocument).toHaveBeenCalledWith('markdown', 'same text');
  });

  it('does not send once the mark has expired', () => {
    vi.useFakeTimers();
    buildAgentSendMessagePath('agt_inbox', 'abandoned');
    vi.advanceTimersByTime(URL_MESSAGE_SEND_TTL_MS + 1);
    mocks.searchParams = new URLSearchParams({ message: 'abandoned' });

    render(<MessageFromUrl />);

    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(mocks.editor!.setDocument).toHaveBeenCalledWith('markdown', 'abandoned');
  });

  it('keeps only the latest mark', () => {
    buildAgentSendMessagePath('agt_inbox', 'first');
    buildAgentSendMessagePath('agt_inbox', 'second');
    mocks.searchParams = new URLSearchParams({ message: 'first' });

    render(<MessageFromUrl />);

    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('sends an in-app message after a link already drafted the same text', () => {
    mocks.searchParams = new URLSearchParams({ message: 'same text' });
    const { rerender } = render(<MessageFromUrl />);
    expect(mocks.editor!.setDocument).toHaveBeenCalledWith('markdown', 'same text');
    expect(mocks.sendMessage).not.toHaveBeenCalled();

    // Still mounted: ⌘K sends the same text to the same agent.
    openPath(buildAgentSendMessagePath('agt_inbox', 'same text'));
    rerender(<MessageFromUrl />);

    expect(mocks.sendMessage).toHaveBeenCalledWith({ message: 'same text' });
  });

  it('neither sends nor fills for a view-only member', () => {
    mocks.canUseResource = false;
    mocks.searchParams = new URLSearchParams({ message: 'view only' });

    render(<MessageFromUrl />);

    expect(mocks.setSearchParams).toHaveBeenCalledTimes(1);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(mocks.editor!.setDocument).not.toHaveBeenCalled();
  });

  it('waits during agent switching on workspace-prefixed routes when route agent differs', () => {
    mocks.pathname = '/team-a/agent/agt_other';
    mocks.params = { aid: 'agt_other' };
    mocks.searchParams = new URLSearchParams({ message: 'for other agent' });

    render(<MessageFromUrl />);

    expect(mocks.setSearchParams).not.toHaveBeenCalled();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(mocks.editor!.setDocument).not.toHaveBeenCalled();
  });

  it('fills the composer on personal project routes whose slug is named agent', () => {
    mocks.pathname = '/project/agent/topic/tpc_1';
    mocks.params = {};
    mocks.searchParams = new URLSearchParams({ message: 'hello project' });

    render(<MessageFromUrl />);

    expect(mocks.setSearchParams).toHaveBeenCalledTimes(1);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(mocks.editor!.setDocument).toHaveBeenCalledWith('markdown', 'hello project');
    expect(mocks.updateInputMessage).toHaveBeenCalledWith('hello project');
  });

  it('resolves inbox slug alias on /popup/agent/inbox so drafts are not blocked', () => {
    mocks.pathname = '/popup/agent/inbox';
    mocks.params = { aid: 'inbox' };
    mocks.searchParams = new URLSearchParams({ message: 'hello popup' });

    render(<MessageFromUrl />);

    expect(mocks.setSearchParams).toHaveBeenCalledTimes(1);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(mocks.editor!.setDocument).toHaveBeenCalledWith('markdown', 'hello popup');
    expect(mocks.updateInputMessage).toHaveBeenCalledWith('hello popup');
  });
});
