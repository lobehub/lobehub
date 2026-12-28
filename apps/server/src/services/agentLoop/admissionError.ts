import { Code, ConnectError } from '@connectrpc/connect';
import { TRPCError } from '@trpc/server';

/** The model of the run can only be reached through the client of its user. */
export class ClientRelayUnavailable extends ConnectError {
  constructor() {
    super('CLIENT_RELAY_UNAVAILABLE', Code.FailedPrecondition);
  }

  // `ConnectError` recognizes every Connect error, also those of another copy of
  // the library. This class must not inherit that.
  static override [Symbol.hasInstance](value: unknown): boolean {
    return Function.prototype[Symbol.hasInstance].call(this, value);
  }
}

/** The Go engine cannot take the request, however often it is sent. */
export class LoopRefusedError extends TRPCError {
  constructor(message: string) {
    super({ code: 'PRECONDITION_FAILED', message });
  }
}

/**
 * What a client without the Go engine is told in a topic that runs on it. Such a client is already
 * released and shows the message as it is, so it is written for its reader, in both languages.
 */
export const clientUpgradeMessage =
  '此话题使用新版智能体引擎，当前版本的应用还不支持在这里发送消息。请刷新页面或更新应用，也可以新建话题继续。 This topic uses the new agent engine, which this version of the app can’t send messages to. Refresh the page or update the app, or start a new topic.';

/** Keeps internal RPC details, file IDs and provider messages on the server. */
export function loopAdmissionError(error: ConnectError): TRPCError {
  if (error instanceof ClientRelayUnavailable)
    return new LoopRefusedError(
      'Client model relay is unavailable on this engine. Choose a server-side model.',
    );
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

export function rethrowLoopAdmissionError(error: unknown): never {
  throw error instanceof ConnectError ? loopAdmissionError(error) : error;
}
