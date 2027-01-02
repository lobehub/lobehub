import { Code, ConnectError } from '@lobechat/proto/web';
import { TRPCClientError } from '@trpc/client';

import type { LambdaRouter } from '@/server/routers/lambda';

import { fromConnectCode } from './codes';

/** As JSON-RPC names an error of the server. The clients only read `data`. */
const SERVER_ERROR = -32_603;

const snakeCase = (name: string) => name.replaceAll(/(?<!^)[A-Z]/g, '_$&').toLowerCase();

/** What a tRPC procedure would have thrown, so that signing out and messages work the same. */
export const toTRPCClientError = (error: unknown, path: string): TRPCClientError<LambdaRouter> => {
  const failure = ConnectError.from(error);
  // Connect wraps what `fetch` throws, and only the cause tells an abort or a page of a proxy.
  if (failure.cause instanceof Error) return TRPCClientError.from(failure.cause);

  return TRPCClientError.from({
    error: {
      code: SERVER_ERROR,
      data: { ...fromConnectCode(snakeCase(Code[failure.code])), path },
      message: failure.rawMessage,
    },
  } as unknown as Parameters<typeof TRPCClientError.from<LambdaRouter>>[0]);
};
