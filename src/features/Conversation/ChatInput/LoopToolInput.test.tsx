// @vitest-environment happy-dom
import type { LoopAction } from '@lobechat/types';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LoopRequestError } from '@/services/agentLoop';

import LoopToolInputCard from './LoopToolInput';

const identity = vi.hoisted(() => ({
  userId: 'owner',
  workspaceId: 'workspace',
  topicId: 'topic',
  threadId: 'thread',
}));
vi.mock('@/store/user', () => ({ useUserStore: () => identity.userId }));
vi.mock('@/store/user/selectors', () => ({
  userProfileSelectors: { userId: () => identity.userId },
}));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => identity.workspaceId,
}));
vi.mock('../store', () => ({
  useConversationStore: (select: (s: { context: typeof identity }) => unknown) =>
    select({ context: identity }),
}));

vi.mock('@/services/electron/system', () => ({ electronSystemService: {} }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/business/client/trpc-headers', () => ({ getBusinessTrpcHeaders: () => ({}) }));
vi.mock('@/services/_auth', () => ({ createHeaderWithAuth: async () => ({}) }));

const form = {
  mode: 'form',
  message: 'Select values',
  requestedSchema: {
    type: 'object',
    required: ['count'],
    properties: { count: { type: 'integer', default: 0 } },
  },
};
const url = { mode: 'url', message: 'Authorize', url: 'https://example.com/authorize' };
const setup = (requests: Record<string, unknown>, version = 2, round = 3, actionVersion = 2) => {
  const action = {
    actionId: 'id',
    executor: 'mcp',
    inputRequired: true,
    inputRound: 3,
    inputVersion: 2,
    status: 'claimed',
    version: actionVersion,
    deadlineMs: Date.now() + 60_000,
  } as LoopAction;
  const client = {
    answer: vi.fn().mockResolvedValue({ accepted: true, version, duplicate: false }),
    toolInput: vi.fn().mockResolvedValue({ version, round, requests }),
  };
  const onSettled = vi.fn();
  const view = render(<LoopToolInputCard action={action} client={client} onSettled={onSettled} />);
  return { action, client, view, onSettled };
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
describe('private input rounds', () => {
  it('answers with the MCP session version even when the action has advanced', async () => {
    const { client, view } = setup({ question: form }, 2, 3, 8);
    fireEvent.click(await view.findByText('mcpElicitation.accept'));
    expect(client.answer).toHaveBeenCalledWith(
      'id',
      expect.objectContaining({ version: 2, round: 3 }),
    );
  });
  it('requires a fresh read after a denied submit and only sends an answer once', async () => {
    const { client, view, onSettled } = setup({ question: form });
    client.answer.mockRejectedValueOnce(new LoopRequestError(403));
    fireEvent.click(await view.findByText('mcpElicitation.accept'));
    await view.findByText('mcpElicitation.readError');
    expect(view.queryByText(form.message)).toBeNull();
    expect(onSettled).toHaveBeenCalledOnce();
    client.toolInput.mockResolvedValueOnce({
      version: 2,
      round: 3,
      requests: { question: { ...form, message: 'Updated' } },
    });
    fireEvent.click(view.getByText('chat:loop.action.retry'));
    await view.findByText('Updated');
    expect(client.answer).toHaveBeenCalledOnce();
    expect(client.toolInput).toHaveBeenCalledTimes(2);
  });
  it.each(['userId', 'workspaceId', 'topicId', 'threadId'] as const)(
    'discards entered answers and aborts a superseded read on %s change',
    async (field) => {
      const { action, client, onSettled, view } = setup({ first: form });
      await view.findByText(form.message);
      const previous = identity[field];
      const pending = Promise.withResolvers<unknown>();
      client.toolInput.mockReturnValueOnce(pending.promise);
      identity[field] = 'changed';
      try {
        view.rerender(<LoopToolInputCard action={action} client={client} onSettled={onSettled} />);
        expect(view.queryByText(form.message)).toBeNull();
        await waitFor(() => expect(client.toolInput).toHaveBeenCalledTimes(2));
        const signal = client.toolInput.mock.calls[1][1] as AbortSignal;
        view.unmount();
        await waitFor(() => expect(signal.aborted).toBe(true));
        expect(client.answer).not.toHaveBeenCalled();
      } finally {
        identity[field] = previous;
        pending.resolve({ version: 2, round: 3, requests: { first: form } });
      }
    },
  );
  it('disables Continue again if reopening the external page fails', async () => {
    const open = vi
      .spyOn(window, 'open')
      .mockReturnValueOnce(null)
      .mockImplementationOnce(() => {
        throw new Error('secret-url');
      })
      .mockReturnValue(null);
    const { view } = setup({ auth: url });
    const launch = await view.findByText('mcpElicitation.open');
    fireEvent.click(launch);
    const submit = view.getByRole('button', {
      name: 'mcpElicitation.continue',
    }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    fireEvent.click(launch);
    expect((await view.findByRole('alert')).textContent).toContain('mcpElicitation.openError');
    expect(submit.disabled).toBe(true);
    expect(view.queryByText('secret-url')).toBeNull();
    fireEvent.click(launch);
    expect(open).toHaveBeenCalledTimes(3);
    expect(view.queryByRole('alert')).toBeNull();
    expect(submit.disabled).toBe(false);
  });
  it('keeps invalid field details collapsed and clears the error when the input changes', async () => {
    const { view, client } = setup({
      first: {
        ...form,
        requestedSchema: {
          type: 'object',
          required: ['project'],
          properties: { project: { type: 'string', minLength: 1 } },
        },
      },
    });
    fireEvent.click(await view.findByText('mcpElicitation.accept'));
    const error = await view.findByRole('alert');
    expect(error.textContent).toContain('mcpElicitation.checkValues');
    expect(error.querySelector('pre')).toBeNull();
    fireEvent.click(view.getByText('asyncState.showDetails'));
    expect(error.querySelector('pre')?.textContent).toContain('project');
    fireEvent.change(view.getByLabelText('project *'), { target: { value: 'checked' } });
    expect(view.queryByRole('alert')).toBeNull();
    expect(client.answer).not.toHaveBeenCalled();
  });

  it('collects a complete batch and never sends a URL, credential or extra content in the authorization reply', async () => {
    const external = vi.spyOn(window, 'open').mockReturnValue(null);
    const { client, view, onSettled } = setup({ count: form, auth: url });
    fireEvent.click(await view.findByText('mcpElicitation.next'));
    expect(client.answer).not.toHaveBeenCalled();
    expect(external).not.toHaveBeenCalled();
    fireEvent.click(await view.findByText('mcpElicitation.open'));
    expect(external).toHaveBeenCalledWith(url.url, '_blank', 'noopener,noreferrer');
    fireEvent.click(await view.findByText('mcpElicitation.continue'));
    await waitFor(() => expect(onSettled).toHaveBeenCalledOnce());
    expect(client.answer).toHaveBeenCalledWith('id', {
      commandId: expect.any(String),
      version: 2,
      round: 3,
      responses: { count: { action: 'accept', content: { count: 0 } }, auth: { action: 'accept' } },
    });
  });

  it('keeps round and command identity on retry, and cancels unvisited keys without opening their URLs', async () => {
    const { client, view } = setup({ first: form, second: url });
    client.answer.mockRejectedValueOnce(new TypeError('disconnected'));
    fireEvent.click(await view.findByText('mcpElicitation.cancel'));
    fireEvent.click(await view.findByText('mcpElicitation.retry'));
    await waitFor(() => expect(client.answer).toHaveBeenCalledTimes(2));
    const sent = client.answer.mock.calls;
    expect(sent[0]).toEqual(sent[1]);
    expect(sent[0][1].responses).toEqual({
      first: { action: 'cancel' },
      second: { action: 'cancel' },
    });
  });

  it.each([
    [{ first: form, second: { ...url, url: 'javascript:void(0)' } }, 2, 3],
    [{ first: form, second: { ...url, url: 'http://example.com/unauthorized' } }, 2, 3],
    [
      {
        first: {
          ...form,
          requestedSchema: { type: 'object', properties: { password: { type: 'string' } } },
        },
      },
      2,
      3,
    ],
    [{ first: form }, 1, 3],
    [{ first: form }, 2, 1],
  ] as const)(
    'rejects invalid, stale or unsafe forms before displaying any key',
    async (requests, v, r) => {
      const { client, view } = setup(requests, v, r);
      await view.findByText('mcpElicitation.readError');
      expect(view.queryByText(form.message)).toBeNull();
      expect(client.answer).not.toHaveBeenCalled();
    },
  );
});
