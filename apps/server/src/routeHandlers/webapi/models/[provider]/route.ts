import type { ChatCompletionErrorPayload } from '@lobechat/model-runtime';
import { AgentRuntimeErrorType, refineErrorCode } from '@lobechat/model-runtime';
import { ChatErrorType } from '@lobechat/types';

import { initModelRuntimeForRequest } from '@/server/modules/AgentRuntime/llmRelay/oneShot';
import { runRouteWithLlmRelayRequest } from '@/server/modules/AgentRuntime/llmRelay/requestScope';
import { checkAuth } from '@/server/routeHandlers/middleware/auth';
import { withNoStore } from '@/server/routeHandlers/middleware/cacheControl';
import { createErrorResponse } from '@/utils/errorResponse';

import { resolveValidWorkspaceIdFromRequest } from '../../_utils/workspace';

const getMessageFromError = (error: unknown): string | undefined => {
  if (error === null || error === undefined) return;
  if (typeof error === 'string') return error;

  if (error instanceof Error) {
    if (error.cause instanceof Error && error.cause.message) return error.cause.message;
    return error.message;
  }

  if (typeof error !== 'object') return;

  const message = (error as { message?: unknown }).message;
  return typeof message === 'string' ? message : undefined;
};

/**
 * Listing models skips the runtime's chat error handling, so a provider SDK error arrives raw.
 * One with an HTTP status is the provider's own answer (a rejected key, a throttle), not a
 * failure of ours: name it, so the caller does not get a blanket 500.
 */
const getProviderErrorType = (
  provider: string,
  error: object,
): ChatCompletionErrorPayload['errorType'] | undefined => {
  const { message, status } = error as { message?: unknown; status?: unknown };
  if (typeof status !== 'number' || status < 400 || status > 599) return;
  if (status === 401) return AgentRuntimeErrorType.InvalidProviderAPIKey;

  const errorType = AgentRuntimeErrorType.ProviderBizError;
  return (
    refineErrorCode({
      errorType,
      httpStatus: status,
      message: typeof message === 'string' ? message : undefined,
      provider,
    }) ?? errorType
  );
};

const createModelListErrorResponse = (provider: string, e: unknown) => {
  let error = e;
  let errorType: ChatCompletionErrorPayload['errorType'] = ChatErrorType.InternalServerError;
  let rest: Partial<ChatCompletionErrorPayload> = {};

  if (e && typeof e === 'object') {
    const {
      error: errorContent,
      errorType: payloadErrorType,
      ...payloadRest
    } = e as Partial<ChatCompletionErrorPayload>;

    error = errorContent || e;
    errorType = payloadErrorType || getProviderErrorType(provider, e) || errorType;
    rest = payloadRest;
  }

  console.error(`Route: [${provider}] ${errorType}:`, error);

  return createErrorResponse(errorType, {
    error,
    ...rest,
    message: getMessageFromError(error) || getMessageFromError(e) || rest.message,
    provider,
  });
};

// A device-only provider is relayed through the requesting tab, which can take
// the whole one-shot relay window (240 s).
export const maxDuration = 300;

const getProviderModels = checkAuth(async (req, { params, userId, serverDB }) => {
  const provider = (await params)!.provider!;

  try {
    const workspaceId = await resolveValidWorkspaceIdFromRequest({ req, serverDB, userId });

    // A provider only the user's device reaches lists its models through the
    // requesting tab (one-shot relay).
    return await runRouteWithLlmRelayRequest(req, userId, async () => {
      // Read user's provider config from database
      const agentRuntime = await initModelRuntimeForRequest(serverDB, userId, provider, {
        workspaceId,
      });

      const list = await agentRuntime.models();

      return Response.json(list);
    });
  } catch (e) {
    return createModelListErrorResponse(provider, e);
  }
});

// The model list is fetched with the caller's provider credentials: never cache it.
export const GET = async (...args: Parameters<typeof getProviderModels>) =>
  withNoStore(await getProviderModels(...args));
