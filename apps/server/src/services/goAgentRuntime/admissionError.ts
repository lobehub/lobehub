import { Code, ConnectError } from '@connectrpc/connect';
import { SWITCH_TO_PREVIOUS_HINT } from '@lobechat/const/harness';
import { TRPCError } from '@trpc/server';

/** What a client reads to offer the other engine. A topic never goes there by itself. */
const canSwitch = { data: { code: 'GoEngineRefused' } };

/** Tells the reader of a failure about the other engine. */
export const withSwitchHint = (message: string) => `${message} ${SWITCH_TO_PREVIOUS_HINT}`;

/** The Go engine cannot take the request, however often it is sent. */
export class GoAgentRuntimeRefusedError extends TRPCError {
  constructor(message: string) {
    super({
      cause: canSwitch,
      code: 'PRECONDITION_FAILED',
      message: withSwitchHint(message),
    });
  }
}

/** Nothing of the request was written, because the turn before it could not be stopped. */
export const goEngineUnreachable = () =>
  new TRPCError({
    cause: canSwitch,
    code: 'SERVICE_UNAVAILABLE',
    message: withSwitchHint('The execution service is temporarily unavailable.'),
  });

/**
 * What a client without the Go engine is told in a topic that runs on it. Such a client is already
 * released and shows the message as it is, so it is written for its reader, in both languages.
 */
export const clientUpgradeMessage =
  '此话题使用新版智能体引擎，当前版本的应用还不支持在这里发送消息。请刷新页面或更新应用，也可以新建话题继续。 This topic uses the new agent engine, which this version of the app can’t send messages to. Refresh the page or update the app, or start a new topic.';

/** What a client that runs a round itself is told while the Go engine still works in the topic. */
export const roundUnderWayMessage =
  '此话题里还有一轮回复没有结束。请等它完成，或先处理等待你确认的操作，再重新发送。 A reply in this topic has not finished. Wait for it, or answer what it is asking you, then send again.';

/** Keeps internal RPC details, file IDs and provider messages on the server. */
export function goAgentRuntimeAdmissionError(error: ConnectError): TRPCError {
  switch (error.code) {
    case Code.PermissionDenied: {
      return new TRPCError({
        code: 'FORBIDDEN',
        message:
          'You no longer have access to a required resource. Check permissions or remove it and try again.',
      });
    }
    case Code.Unauthenticated: {
      return new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'Sign in to continue this conversation.',
      });
    }
    case Code.InvalidArgument: {
      return new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Check the message and its referenced resources.',
      });
    }
    case Code.NotFound: {
      return new TRPCError({
        code: 'NOT_FOUND',
        message: 'A required resource could not be found.',
      });
    }
    case Code.Aborted:
    case Code.AlreadyExists:
    case Code.FailedPrecondition: {
      return new TRPCError({
        code: 'CONFLICT',
        message: 'The conversation changed. Refresh it before sending again.',
      });
    }
    case Code.ResourceExhausted: {
      return new TRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: 'The conversation has reached its current run limit.',
      });
    }
    default: {
      return new TRPCError({
        code: 'SERVICE_UNAVAILABLE',
        message: 'The execution service is temporarily unavailable.',
      });
    }
  }
}

export function rethrowGoAgentRuntimeAdmissionError(error: unknown): never {
  throw error instanceof ConnectError ? goAgentRuntimeAdmissionError(error) : error;
}
