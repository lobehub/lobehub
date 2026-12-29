import { Code, ConnectError } from '@connectrpc/connect';
import { compressionGzip } from '@connectrpc/connect-node';
import type {
  ExecuteToolEvent,
  HostService,
  RelayModelCallEvent,
} from '@lobechat/proto/agent-runtime/host';
import type { RpcServiceOptions, ServiceImpl } from '@lobechat/proto/server';

import { getServerDB } from '@/database/core/db-adaptor';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { streamInTurn, turnLog, withTurn } from '@/server/utils/goAgentRuntimeLog';
import { isStopping } from '@/server/utils/shutdown';

import { hostService } from './service';

/** Images and device results come and go in one message. */
const messageBytes = 64 * 1024 * 1024;

export const agentRuntimeHostOptions: RpcServiceOptions = {
  acceptCompression: [compressionGzip],
  readMaxBytes: messageBytes,
  writeMaxBytes: messageBytes,
};

const current = async () => {
  const deployment = readGoAgentRuntimeDeployment();
  if (!deployment) throw new ConnectError('The engine is off here', Code.Unimplemented);
  return hostService(await getServerDB(), deployment);
};

/** Go repeats a call that ends as unavailable, and takes any other code for an answer. */
const failed = (error: unknown) => {
  if (error instanceof ConnectError) return error;
  turnLog.error('Cannot answer the engine', { error });
  return new ConnectError('Agent service unavailable', Code.Unavailable);
};

const codeOf = (error: unknown) => Code[ConnectError.from(error).code];

/** What the execution engine asks this server for: the tools and the events of its turns. */
export const agentRuntimeHost: ServiceImpl<typeof HostService> = {
  async *executeTool(request, context) {
    // This port stays open until the last request of the application is done, which can take an
    // hour. The engine finds another server for a tool that has not begun.
    if (isStopping()) throw new ConnectError('This server is stopping', Code.Unavailable);
    const { apiName, dispatchId, identifier, stepIndex, turnId } = request;
    const startedAt = Date.now();
    let outcome = 'cancelled';
    try {
      const service = await current();
      const events = service.executeTool(request, context) as AsyncGenerator<ExecuteToolEvent>;
      for await (const event of streamInTurn(turnId, events)) {
        if (event.kind.case === 'result' || event.kind.case === 'deferred')
          outcome = event.kind.case;
        yield event;
      }
    } catch (error) {
      const answer = withTurn(turnId, () => failed(error));
      outcome = codeOf(answer);
      throw answer;
    } finally {
      turnLog.sampled('A tool was called', {
        apiName,
        dispatchId,
        identifier,
        ms: Date.now() - startedAt,
        operationId: turnId,
        outcome,
        stepIndex,
      });
    }
  },
  async *relayModelCall(request, context) {
    // The engine finds another server, and the device never hears of this one.
    if (isStopping()) throw new ConnectError('This server is stopping', Code.Unavailable);
    const { attempt, callId, stepIndex, turnId } = request;
    const startedAt = Date.now();
    let outcome = 'cancelled';
    try {
      const service = await current();
      const events = service.relayModelCall(
        request,
        context,
      ) as AsyncGenerator<RelayModelCallEvent>;
      for await (const event of streamInTurn(turnId, events)) {
        if (event.kind.case === 'end') outcome = 'completed';
        if (event.kind.case === 'failed') outcome = event.kind.value.wait ? 'waits' : 'failed';
        yield event;
      }
    } catch (error) {
      const answer = withTurn(turnId, () => failed(error));
      outcome = codeOf(answer);
      throw answer;
    } finally {
      turnLog.sampled('A model call was relayed', {
        attempt,
        callId,
        ms: Date.now() - startedAt,
        operationId: turnId,
        outcome,
        stepIndex,
      });
    }
  },
  async onTurnEvent(event, context) {
    const { eventId, kind, turnId } = event;
    const startedAt = Date.now();
    const line = () => ({
      event: kind.case,
      eventId,
      ms: Date.now() - startedAt,
      operationId: turnId,
    });
    try {
      const result = await withTurn(turnId, async () =>
        (await current()).onTurnEvent(event, context),
      );
      if (kind.case === 'stepCompleted') turnLog.sampled('An event was handled', line());
      else turnLog.info('An event was handled', line());
      return result;
    } catch (error) {
      const answer = withTurn(turnId, () => failed(error));
      turnLog.warn('An event was not handled, and comes again', {
        ...line(),
        code: codeOf(answer),
      });
      throw answer;
    }
  },
};
