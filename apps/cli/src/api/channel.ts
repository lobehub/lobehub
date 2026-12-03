import type { ChannelCliApi } from '@lobechat/types';
import { TRPCClientError } from '@trpc/client';

import { getTrpcClient } from './client';

export const CHANNELS_NOT_ENABLED_MESSAGE =
  '此服务器未启用 Channels (Channels are not enabled on this server)';

/** A server without channels has no `channel.*` procedures: tRPC answers with NOT_FOUND. */
export const isMissingChannelProcedure = (error: unknown) =>
  error instanceof TRPCClientError &&
  error.data?.code === 'NOT_FOUND' &&
  /No procedure found|-procedure on path/.test(error.message);

const guard = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    if (isMissingChannelProcedure(error))
      throw new Error(CHANNELS_NOT_ENABLED_MESSAGE, { cause: error });
    throw error;
  }
};

export type AnyProcedure = {
  mutate: (input: unknown) => Promise<unknown>;
  query: (input: unknown) => Promise<unknown>;
};

/**
 * The typed `channel.*` client the `channel`, `card` and `connector` commands use. A call to a
 * server without channels fails with {@link CHANNELS_NOT_ENABLED_MESSAGE}.
 */
export const wrapChannelApi = <Api = ChannelCliApi>(channel: Record<string, AnyProcedure>): Api =>
  new Proxy({} as object, {
    get: (_, name: string) => ({
      mutate: (input: unknown) => guard(() => channel[name].mutate(input)),
      query: (input: unknown) => guard(() => channel[name].query(input)),
    }),
  }) as Api;

export const getChannelApi = async (): Promise<ChannelCliApi> => {
  const client = await getTrpcClient();
  return wrapChannelApi((client as unknown as { channel: Record<string, AnyProcedure> }).channel);
};
