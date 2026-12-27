import type { ChannelCliApi } from '@lobechat/types';
import { TRPCClientError } from '@trpc/client';

import { channelRunOperationId } from '../commands/goal/reads';
import { getTrpcClient } from './client';

export const CHANNELS_NOT_ENABLED_MESSAGE =
  '此服务器未启用 Channels (Channels are not enabled on this server)';

/** A server without channels has no `channel.*` procedures: tRPC answers with NOT_FOUND. */
export const isMissingChannelProcedure = (error: unknown) =>
  error instanceof TRPCClientError &&
  error.data?.code === 'NOT_FOUND' &&
  /No procedure found|-procedure on path/.test(error.message);

/** A Channels server older than this CLI lacks only the procedures added since. */
export const procedureNotSupportedMessage = (name: string) =>
  `此服务器的 Channels 版本较旧，不支持 channel.${name}，请升级服务器 (This server's Channels do not support channel.${name} yet; update the server)`;

/** The procedure every Channels server has had, so a call to it tells version skew apart. */
const PROBE = 'cardGuide';

const guard = async <T>(
  channel: Record<string, AnyProcedure>,
  name: string,
  run: () => Promise<T>,
): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    if (!isMissingChannelProcedure(error)) throw error;
    // Only the missing procedure's server answers the probe with something other than NOT_FOUND.
    const hasChannels =
      name !== PROBE &&
      (await Promise.resolve()
        .then(() => channel[PROBE].query(undefined))
        .then(
          () => true,
          (probeError: unknown) => !isMissingChannelProcedure(probeError),
        ));
    throw new Error(
      hasChannels ? procedureNotSupportedMessage(name) : CHANNELS_NOT_ENABLED_MESSAGE,
      { cause: error },
    );
  }
};

export type AnyProcedure = {
  mutate: (input: unknown) => Promise<unknown>;
  query: (input: unknown) => Promise<unknown>;
};

/**
 * The typed `channel.*` client the `channel`, `card` and `connector` commands use. A call to a
 * server without channels fails with {@link CHANNELS_NOT_ENABLED_MESSAGE}; one to a Channels
 * server that predates the procedure, with {@link procedureNotSupportedMessage}.
 */
export const wrapChannelApi = <Api = ChannelCliApi>(channel: Record<string, AnyProcedure>): Api =>
  new Proxy({} as object, {
    get: (_, name: string) => ({
      mutate: (input: unknown) => guard(channel, name, () => channel[name].mutate(input)),
      query: (input: unknown) => guard(channel, name, () => channel[name].query(input)),
    }),
  }) as Api;

/**
 * Every call names the Channel run a person's own login acts for (`LOBEHUB_OPERATION_ID`): the
 * server then checks it is that person's running Channel run. A run token names its own run, and
 * sends nothing extra, so servers that predate the login path keep accepting it.
 */
export const withRunOperation = (
  channel: Record<string, AnyProcedure>,
  operationId: string | undefined,
): Record<string, AnyProcedure> => {
  if (!operationId) return channel;
  const named = (input: unknown) =>
    input === undefined || (input && typeof input === 'object' && !Array.isArray(input))
      ? { ...(input as object | undefined), operationId }
      : input;
  return new Proxy({} as Record<string, AnyProcedure>, {
    get: (_, name: string) => ({
      mutate: (input: unknown) => channel[name].mutate(named(input)),
      query: (input: unknown) => channel[name].query(named(input)),
    }),
  });
};

export const getChannelApi = async (): Promise<ChannelCliApi> => {
  const client = await getTrpcClient();
  return wrapChannelApi(
    withRunOperation(
      (client as unknown as { channel: Record<string, AnyProcedure> }).channel,
      channelRunOperationId(),
    ),
  );
};
