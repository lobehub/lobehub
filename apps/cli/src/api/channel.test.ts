import { TRPCClientError } from '@trpc/client';
import { describe, expect, it, vi } from 'vitest';

import {
  CHANNELS_NOT_ENABLED_MESSAGE,
  procedureNotSupportedMessage,
  withRunOperation,
  wrapChannelApi,
} from './channel';

const missing = (path: string) =>
  TRPCClientError.from({
    error: {
      code: -32004,
      data: { code: 'NOT_FOUND', httpStatus: 404, path },
      message: `No procedure found on path "${path}"`,
    },
  });

describe('wrapChannelApi', () => {
  it('passes calls and results through', async () => {
    const query = vi.fn().mockResolvedValue({ guide: 'g' });
    const api = wrapChannelApi({ cardGuide: { mutate: vi.fn(), query } });

    await expect(api.cardGuide.query({ components: ['Card'] })).resolves.toEqual({ guide: 'g' });
    expect(query).toHaveBeenCalledWith({ components: ['Card'] });
  });

  it('says the server has no channels when the procedure does not exist', async () => {
    const api = wrapChannelApi({
      cardGuide: {
        mutate: vi.fn(),
        query: vi.fn().mockRejectedValue(missing('channel.cardGuide')),
      },
      readMessages: {
        mutate: vi.fn(),
        query: vi.fn().mockRejectedValue(missing('channel.readMessages')),
      },
      sendMessage: {
        mutate: vi.fn().mockRejectedValue(missing('channel.sendMessage')),
        query: vi.fn(),
      },
    });

    await expect(api.readMessages.query({})).rejects.toThrow(CHANNELS_NOT_ENABLED_MESSAGE);
    await expect(
      api.sendMessage.mutate({ agentIds: ['agt_1'], content: 'hi', requestKey: 'k' }),
    ).rejects.toThrow('此服务器未启用 Channels');
  });

  it('says the server is older when Channels answer but the procedure does not exist', async () => {
    const api = wrapChannelApi({
      cardGuide: { mutate: vi.fn(), query: vi.fn().mockResolvedValue({ guide: 'g' }) },
      startThread: {
        mutate: vi.fn().mockRejectedValue(missing('channel.startThread')),
        query: vi.fn(),
      },
    });

    await expect(
      api.startThread.mutate({ content: 'c', requestKey: 'k', title: 't' }),
    ).rejects.toThrow(procedureNotSupportedMessage('startThread'));
  });

  it('keeps other errors as they are', async () => {
    const forbidden = TRPCClientError.from({
      error: {
        code: -32003,
        data: { code: 'FORBIDDEN', httpStatus: 403 },
        message: 'Channels are off',
      },
    });
    const api = wrapChannelApi({
      listChannels: { mutate: vi.fn(), query: vi.fn().mockRejectedValue(forbidden) },
    });

    await expect(api.listChannels.query({})).rejects.toThrow('Channels are off');
  });
});

describe('withRunOperation', () => {
  it('names the run on every call a login makes inside it', async () => {
    const query = vi.fn().mockResolvedValue('ok');
    const mutate = vi.fn().mockResolvedValue('ok');
    const api = withRunOperation({ cardGuide: { mutate, query } }, 'op-run');

    await api.cardGuide.query(undefined);
    await api.cardGuide.query({ components: ['Card'] });
    await api.cardGuide.mutate({ content: 'x' });
    expect(query.mock.calls).toEqual([
      [{ operationId: 'op-run' }],
      [{ components: ['Card'], operationId: 'op-run' }],
    ]);
    expect(mutate).toHaveBeenCalledWith({ content: 'x', operationId: 'op-run' });
  });

  it('sends nothing extra with a run token, which names its own run', () => {
    const channel = { cardGuide: { mutate: vi.fn(), query: vi.fn() } };
    expect(withRunOperation(channel, undefined)).toBe(channel);
  });
});
