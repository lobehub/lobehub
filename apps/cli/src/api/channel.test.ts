import { TRPCClientError } from '@trpc/client';
import { describe, expect, it, vi } from 'vitest';

import {
  CHANNELS_NOT_ENABLED_MESSAGE,
  procedureNotSupportedMessage,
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
