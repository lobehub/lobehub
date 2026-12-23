// @vitest-environment happy-dom
import type { ConversationContext, LoopAction } from '@lobechat/types';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LoopContextTrigger } from '@/features/ChatInput/ActionBar/Token/loopContextTrigger';
import { type LoopClient, LoopRequestError } from '@/services/agentLoop';
import { notifyLoopSuccessor } from '@/store/chat/slices/agentRun/actions/transports/gateway/loopApprovalHints';

import LoopApproval from './LoopApproval';
import LoopPendingApprovals from './LoopPendingApprovals';

const branch = vi.hoisted(() => ({
  user: 'u1',
  workspace: 'w1',
  actions: vi.fn(),
  reconnect: vi.fn(),
  follow: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/store/user', () => ({ useUserStore: () => branch.user }));
vi.mock('@/store/user/selectors', () => ({ userProfileSelectors: { userId: () => branch.user } }));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => branch.workspace,
}));
vi.mock('@/hooks/useGatewayReconnect', () => ({ useGatewayReconnect: branch.reconnect }));
vi.mock('@/store/chat', () => ({ useChatStore: () => undefined }));
vi.mock('@/store/chat/slices/agentRun/actions/transports/gateway/loopSession', () => ({
  followQueuedTurn: branch.follow,
}));
vi.mock('@/services/agentLoop', () => ({
  createLoopClient: () => ({ actions: branch.actions }),
  LoopRequestError: class extends Error {
    constructor(readonly status: number) {
      super('denied');
    }
  },
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/libs/next/dynamic', () => ({ default: () => () => null }));

const fixture = {
  actionId: 'local-operation',
  argsDigest: 'c'.repeat(64),
  arguments: '{}',
  callId: 'c',
  deadlineMs: Date.now() + 60_000,
  executor: 'device',
  name: 'lobe-local-system____listLocalFiles____builtin',
  status: 'pending',
  target: 'registered device',
  version: 3,
} satisfies LoopAction;

describe('device approval', () => {
  beforeEach(() => {
    branch.actions.mockReset();
    branch.follow.mockClear();
    branch.reconnect.mockClear();
  });
  afterEach(cleanup);
  const card = (action: LoopAction, decide = vi.fn()) => (
    <LoopApproval
      action={action}
      client={{ decide } as unknown as LoopClient}
      onSettled={vi.fn()}
    />
  );
  const button = () =>
    screen.getByRole('button', { name: 'loop.action.approve' }) as HTMLButtonElement;

  const pending = (threadId = 'thread') => (
    <LoopContextTrigger value={() => {}}>
      <LoopPendingApprovals
        context={{ agentId: 'agent', topicId: 'topic', threadId } as ConversationContext}
      />
    </LoopContextTrigger>
  );
  const offered = {
    items: [{ operationId: 'op', action: { ...fixture, workingDirectory: '/approved' } }],
  };
  it('only resumes a fresh marker for the rendered thread when reloading an empty approval list', async () => {
    const marker = {
      topicId: 'topic',
      agentId: 'agent',
      threadId: 'branch',
      operationId: 'thread-op',
      engine: 'go-v1',
      assistantMessageId: 'reply',
    };
    branch.actions.mockResolvedValue({ items: [], runningOperation: marker });
    const view = render(pending('branch'));
    await waitFor(() => expect(branch.reconnect).toHaveBeenCalledWith('topic', marker, 'agent'));
    branch.reconnect.mockClear();
    view.rerender(pending('other'));
    await waitFor(() => expect(branch.actions).toHaveBeenCalledTimes(2));
    expect(branch.reconnect).not.toHaveBeenCalledWith('topic', marker, 'agent');
  });
  it('refreshes on focus and online and cannot follow after permission was denied', async () => {
    branch.actions
      .mockResolvedValueOnce(offered)
      .mockRejectedValueOnce(new LoopRequestError(403))
      .mockResolvedValueOnce({ items: [] });
    render(pending());
    await waitFor(() => expect(button().disabled).toBe(false));
    window.dispatchEvent(new Event('focus'));
    await screen.findByText('loop.action.loadError');
    expect(screen.queryByText('loop.action.approve')).toBeNull();
    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(screen.queryByText('loop.action.loadError')).toBeNull());
    expect(branch.actions).toHaveBeenCalledTimes(3);
    expect(branch.follow).not.toHaveBeenCalled();
  });
  it('discards late reads for the previous thread and cancels outstanding reads on exit', async () => {
    const stale = Promise.withResolvers<typeof offered>();
    const active = Promise.withResolvers<typeof offered>();
    branch.actions.mockReturnValueOnce(stale.promise).mockReturnValueOnce(active.promise);
    const view = render(pending('old'));
    await waitFor(() => expect(branch.actions).toHaveBeenCalledOnce());
    view.rerender(pending('new'));
    await waitFor(() => expect(branch.actions).toHaveBeenCalledTimes(2));
    const [old, current] = branch.actions.mock.calls;
    expect(old[1]).toBe('old');
    expect(current[1]).toBe('new');
    await waitFor(() => expect(old[2].aborted).toBe(true));
    stale.resolve(offered);
    expect(screen.queryByText('loop.action.approve')).toBeNull();
    view.unmount();
    await waitFor(() => expect(current[2].aborted).toBe(true));
    active.resolve(offered);
  });
  it('removes actionable private data when accounts switch and discards revoked results on retry', async () => {
    branch.actions
      .mockResolvedValueOnce(offered)
      .mockRejectedValueOnce(new LoopRequestError(403))
      .mockResolvedValueOnce({ items: [] });
    const view = render(pending());
    await waitFor(() => expect(button().disabled).toBe(false));
    branch.user = 'u2';
    try {
      view.rerender(pending());
      expect(screen.queryByRole('button', { name: 'loop.action.approve' })).toBeNull();
      await screen.findByText('loop.action.loadError');
      fireEvent.click(screen.getByText('loop.action.retry'));
      await waitFor(() => expect(screen.queryByText('loop.action.loadError')).toBeNull());
      expect(branch.follow).not.toHaveBeenCalled();
    } finally {
      branch.user = 'u1';
    }
  });
  it('drops cached actions on background errors and only follows an authorized handoff', async () => {
    branch.actions
      .mockResolvedValueOnce(offered)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ items: [] });
    const view = render(pending());
    await waitFor(() => expect(button().disabled).toBe(false));
    const meta = {
      agentId: 'agent',
      topicId: 'topic',
      threadId: 'thread',
      originActionId: fixture.actionId,
      historyRev: 4,
    };
    notifyLoopSuccessor(meta, 'other');
    expect(branch.actions).toHaveBeenCalledOnce();
    notifyLoopSuccessor(meta, 'w1');
    await screen.findByText('loop.action.loadError');
    expect(screen.queryByRole('button', { name: 'loop.action.approve' })).toBeNull();
    fireEvent.click(screen.getByText('loop.action.retry'));
    await waitFor(() => expect(branch.follow).toHaveBeenCalledOnce());
    expect(branch.follow).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ operationId: 'op', topicId: 'topic' }),
      expect.objectContaining({ threadId: 'thread' }),
      'w1',
    );
    view.unmount();
    window.dispatchEvent(new Event('online'));
    expect(branch.actions).toHaveBeenCalledTimes(3);
  });

  it('does not approve the stream-only version and sends the version with a confirmed directory', async () => {
    const decide = vi.fn();
    const { rerender } = render(card(fixture, decide));
    expect(screen.getByRole('status').textContent).toBe('loop.action.directoryLoading');
    expect(button().disabled).toBe(true);
    fireEvent.click(button());
    expect(decide).not.toHaveBeenCalled();
    const action = { ...fixture, version: 5, workingDirectory: '/projects/<docs> & files' };
    rerender(card(action, decide));
    expect(screen.getByRole('status').textContent).toContain(action.workingDirectory);
    expect(button().disabled).toBe(false);
    fireEvent.click(button());
    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith(action.actionId, {
        commandId: expect.any(String),
        decision: 'approve',
        version: 5,
      }),
    );
  });

  it.each(['writeFile', 'editFile', 'moveFiles'])(
    'only approves a confirmed %s revision',
    async (api) => {
      const decide = vi.fn();
      const name = 'lobe-local-system____' + api + '____builtin';
      const action = { ...fixture, name, workingDirectory: '/projects' };
      const { rerender } = render(card(action, decide));
      expect(screen.getByText(`builtins.lobe-local-system.apiName.${api}`)).toBeTruthy();
      expect(button().disabled).toBe(true);
      expect(screen.getByRole('status').textContent).toContain(
        'loop.action.fileVersionUnavailable',
      );
      const resourceVersion = 'a'.repeat(64);
      rerender(card({ ...action, workingDirectory: null, resourceVersion }, decide));
      expect(button().disabled).toBe(true);
      rerender(card({ ...action, resourceVersion }, decide));
      expect(screen.getByRole('status').textContent).toContain(resourceVersion);
      fireEvent.click(button());
      await waitFor(() => expect(button().disabled).toBe(false));
      expect(decide).toHaveBeenCalledWith(action.actionId, {
        commandId: expect.any(String),
        decision: 'approve',
        resourceVersion,
        version: action.version,
      });
      const next = 'b'.repeat(64);
      rerender(card({ ...action, resourceVersion: next }, decide));
      fireEvent.click(button());
      await waitFor(() => expect(button().disabled).toBe(false));
      expect(decide.mock.calls[1][1].commandId).not.toBe(decide.mock.calls[0][1].commandId);
      expect(decide.mock.calls[1][1].resourceVersion).toBe(next);
      fireEvent.click(screen.getByRole('button', { name: 'loop.action.reject' }));
      await waitFor(() => expect(decide.mock.calls[2][1].decision).toBe('reject'));
      expect(decide.mock.calls[2][1]).not.toHaveProperty('resourceVersion');
    },
  );

  it('sends the typed reason with a refusal and never with an approval', async () => {
    const decide = vi.fn();
    render(card({ ...fixture, workingDirectory: '/projects' }, decide));
    const reason = screen.getByRole('textbox', {
      name: 'tool.intervention.rejectReasonPlaceholder',
    });
    fireEvent.change(reason, { target: { value: '  use the staging file  ' } });
    fireEvent.click(button());
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(decide.mock.calls[0][1]).not.toHaveProperty('text');
    const reject = screen.getByRole('button', { name: 'loop.action.reject' });
    fireEvent.click(reject);
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(decide.mock.calls[1][1]).toMatchObject({
      decision: 'reject',
      text: 'use the staging file',
    });
    // A changed reason is another command. A blank one is left out.
    fireEvent.change(reason, { target: { value: ' ' } });
    fireEvent.click(reject);
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(3));
    expect(decide.mock.calls[2][1]).not.toHaveProperty('text');
    expect(decide.mock.calls[2][1].commandId).not.toBe(decide.mock.calls[1][1].commandId);
  });

  it('distinguishes an unbound directory and leaves unrelated tools alone', () => {
    const { rerender } = render(card({ ...fixture, workingDirectory: null }));
    expect(screen.getByRole('status').textContent).toBe('loop.action.directoryDefault');
    expect(button().disabled).toBe(false);
    rerender(card({ ...fixture, name: 'sample____write____mcp' }));
    expect(screen.queryByRole('status')).toBeNull();
    expect(button().disabled).toBe(false);
  });
});
