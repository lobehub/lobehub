import type { HostService, Refusal } from '@lobechat/proto/api/host';
import type { ServiceImpl } from '@lobechat/proto/server';
import { TRPCError } from '@trpc/server';

import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { appEnv } from '@/envs/app';
import { toConnectCode } from '@/libs/trpc/goApi/codes';
import { GO_API_METHODS, type GoApiProcedure } from '@/libs/trpc/goApi/methods';
import { createCallerFactory, router } from '@/libs/trpc/lambda';
import { createLambdaContext, type LambdaContext } from '@/libs/trpc/lambda/context';
import { createResponseMeta } from '@/libs/trpc/utils/responseMeta';

/**
 * Who sent a request, by the procedure that the procedures which Go has too are made of. Nothing
 * here decides anything, so it cannot differ from tRPC.
 */
const identify = wsCompatProcedure.query(({ ctx }) => ({
  userId: ctx.userId,
  workspaceId: ctx.workspaceId ?? '',
}));

const PROCEDURE_OF = new Map(
  Object.entries(GO_API_METHODS).map(([path, method]) => [
    method as string,
    path as GoApiProcedure,
  ]),
);

/**
 * `identify` under the path of the real procedure, because the path decides which scope an API key
 * needs (`requiredApiKeyScopeForTrpc`).
 */
const callerOf = (path: GoApiProcedure, context: LambdaContext) => {
  const [namespace, name] = path.split('.');
  const identity = router({ [namespace]: router({ [name]: identify }) });
  return createCallerFactory(identity)(context) as unknown as Record<
    string,
    Record<string, () => Promise<{ userId: string; workspaceId: string }>>
  >;
};

const refusalOf = (
  error: TRPCError,
  ctx?: LambdaContext,
): Omit<Refusal, '$typeName'> | undefined => {
  const code = toConnectCode(error.code);
  // An outage is not a refusal: the service tells the client to try again.
  if (!code || ['internal', 'unavailable', 'deadline_exceeded'].includes(code)) return;

  const headers: Record<string, string> = {};
  createResponseMeta({ ctx, errors: [error] }).headers?.forEach((value, name) => {
    if (name.startsWith('x-auth-')) headers[name] = value;
  });
  return { code, headers, message: error.message };
};

/** What the API service in Go asks this server for. */
export const goApiHost: ServiceImpl<typeof HostService> = {
  async authenticate({ headers, method }) {
    const path = PROCEDURE_OF.get(method);
    if (!path)
      return {
        result: {
          case: 'refusal',
          value: { code: 'unimplemented', message: `${method} is not in GO_API_METHODS` },
        },
      };

    // Only its headers say who sent it. The address is that of this deployment, as for a browser.
    const request = new Request(new URL(`/trpc/lambda/${path}`, appEnv.APP_URL), { headers });
    const context = await createLambdaContext(request);
    const [namespace, name] = path.split('.');
    try {
      const value = await callerOf(path, context)[namespace][name]();
      return { result: { case: 'identity', value } };
    } catch (error) {
      const value = error instanceof TRPCError ? refusalOf(error, context) : undefined;
      if (!value) throw error;
      return { result: { case: 'refusal', value } };
    }
  },
};
