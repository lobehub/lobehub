// @vitest-environment happy-dom
import type { LoopAction } from '@lobechat/types';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import LoopToolInputCard from './LoopToolInput';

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
const setup = (requests: Record<string, unknown>, version = 2, round = 3) => {
  const action = {
    actionId: 'id',
    executor: 'mcp',
    inputRequired: true,
    inputRound: 3,
    status: 'claimed',
    version: 2,
    deadlineMs: Date.now() + 60_000,
  } as LoopAction;
  const client = {
    answer: vi.fn().mockResolvedValue({ accepted: true, version, duplicate: false }),
    toolInput: vi.fn().mockResolvedValue({ version, round, requests }),
  };
  const onSettled = vi.fn();
  const view = render(<LoopToolInputCard action={action} client={client} onSettled={onSettled} />);
  return { client, view, onSettled };
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
describe('private input rounds', () => {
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
