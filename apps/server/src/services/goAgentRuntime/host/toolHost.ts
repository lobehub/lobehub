import { Code, ConnectError } from '@connectrpc/connect';
import { MCP_CONTINUATION_CONTROL } from '@lobechat/mcp-elicitation/types';
import type { ExecuteToolEvent, ExecuteToolRequest } from '@lobechat/proto/agent-runtime/host';
import type { SignalRequest, SignalResponse } from '@lobechat/proto/agent-runtime/signal';
import { isRecord } from '@lobechat/utils/object';

import type { LobeChatDatabase } from '@/database/type';
import { hookDispatcher } from '@/server/services/agentRuntime/hooks';
import type { HostKey, HostStore } from '@/server/services/redis/agentRuntimeHost';
import type { McpInteraction, McpQuestion } from '@/server/services/toolExecution/types';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';
import { holdUntilSettled } from '@/server/utils/scheduleAfterResponse';

import type { ChildLauncher } from './children';
import { groupStarted } from './childResult';
import {
  type Continuation,
  openContinuation,
  sealContinuation,
  type ShellWait,
} from './continuation';
import { renewCredentialGrants } from './credentialGrants';
import { withDeviceQuestions } from './deviceQuestion';
import { handAnswer, keepReply, pollMs, readReply, ToolExecution, wait } from './execution';
import { answerUnkept, isUnkept, runInternalCall } from './internalCalls';
import { returnResult } from './lateResult';
import { type HostOperation, isEnded, loadOperation } from './operation';
import {
  answerFailed,
  answerMcpCall,
  describeQuestion,
  keepQuestion,
  readAnswers,
  unanswered,
} from './question';
import {
  keepParentCall,
  type LookAgain,
  materialsAfter,
  type MergeMaterials,
  type RefreshServices,
} from './refresh';
import { acceptedEvent, deferredEvent, resultEvent } from './reply';
import { openToolRuntime, type ToolRunFacts, type ToolStepFacts } from './runtime';
import { sha256 } from './seal';
import { shellExpired } from './shell';
import { runTool, type ToolCall, type ToolRunReply } from './toolRun';

export interface HostServices extends RefreshServices {
  children: ChildLauncher;
  db: LobeChatDatabase;
  lookAgain?: LookAgain;
  mergeMaterials?: MergeMaterials;
  /** `TurnService.Signal`. */
  signal: (request: SignalRequest) => Promise<SignalResponse>;
}

interface PreparedCall {
  continuation?: Continuation;
  id: string;
  /** Which reply of the call answers this request. */
  index: number;
  operation: HostOperation;
  request: ExecuteToolRequest;
  run: ToolRunFacts;
  step: ToolStepFacts;
  /** Where the keys of its turn are. */
  store: HostStore;
}

/** Who took a call has this long to start it. */
const claimMs = 30_000;
const dayMs = 24 * 60 * 60_000;
/** After its deadline, a started call is remembered this long. Longer than any outage of Go. */
const startedMs = 7 * dayMs;
/** A cancelled tool gets this long to give its real result. */
const settleMs = 10_000;
const cancelPollMs = 10_000;
/** The process that runs a call says so this often, and the first time again soon after its start. */
const beatMs = 5000;
const secondBeatMs = 1000;
/** What it said counts this long. */
const aliveMs = 30_000;
/** Without a word for this long after that, the process is gone. */
const silentMs = 30_000;
/** The previous engine's limit for a call that goes on after an answer. */
const answeredMs = 14 * 60_000;

const claimKey = (id: string): HostKey => `tool:call:${id}`;
const startedKey = (id: string): HostKey => `tool:started:${id}`;
const aliveKey = (id: string): HostKey => `tool:alive:${id}`;
const cancelKey = (dispatchId: string): HostKey => `tool:cancelled:${dispatchId}`;
const clearedKey = (dispatchId: string): HostKey => `tool:cleared:${dispatchId}`;

const lostConnection = new Error(
  'The previous MCP continuation lost its connection. Its outcome is unknown; the operation was not repeated.',
);

/**
 * Runs the tools of this process. A request never runs a call twice: it joins
 * the run that exists, here or on another replica, or gets its reply.
 */
export class ToolHost {
  private readonly listening = new Map<HostStore, Promise<void>>();
  private readonly running = new Map<string, ToolExecution>();

  constructor(private readonly services: HostServices) {}

  /** `HostService.ExecuteTool`. */
  async *execute(
    request: ExecuteToolRequest,
    signal: AbortSignal,
  ): AsyncGenerator<ExecuteToolEvent> {
    try {
      yield* this.serve(request, signal);
    } catch (error) {
      if (error instanceof ConnectError) throw error;
      // A tool's own failure is a result. This is a lost database or Redis,
      // and Go would take any other code for a refusal.
      turnLog.error('Cannot serve a tool call', { dispatchId: request.dispatchId, error });
      throw new ConnectError('Cannot serve the call now', Code.Unavailable);
    }
  }

  private async *serve(
    request: ExecuteToolRequest,
    signal: AbortSignal,
  ): AsyncGenerator<ExecuteToolEvent> {
    const call = await this.prepare(request);
    if (isUnkept(request)) {
      yield* this.answerNow(call);
      return;
    }
    const { id, index, store } = call;
    await this.listen(store);

    const deadlineMs = Number(request.deadlineMs);
    const resumed = call.continuation?.kind === 'mcp-open';
    const claimed =
      !resumed &&
      !this.running.has(id) &&
      !(await this.hasStarted(call)) &&
      (await store.setNew(claimKey(id), '1', claimMs));
    if (claimed) {
      let accepted = false;
      try {
        if (isEnded(call.operation))
          throw new ConnectError('The turn has ended', Code.FailedPrecondition);
        yield acceptedEvent();
        accepted = !signal.aborted;
      } finally {
        // Nothing has started, so the call may be sent again.
        if (!accepted) await store.delete(claimKey(id));
      }
      if (!accepted) return;
      // The claim can have run out while `Accepted` was on its way.
      if (await this.noteStart(call)) this.start(call);
    } else {
      yield acceptedEvent();
      if (resumed) await this.answerOpenCall(call);
    }

    const stop = deadlineMs
      ? AbortSignal.any([signal, timeout(deadlineMs + settleMs - Date.now())])
      : signal;
    if (signal.aborted) return;
    const execution = this.running.get(id);
    execution?.attach();
    // A lost connection counts at once, even when nobody asks for the rest.
    const detach = () => {
      signal.removeEventListener('abort', detach);
      execution?.detach();
    };
    signal.addEventListener('abort', detach);
    try {
      const reply = execution
        ? await execution.follow(index, stop)
        : await this.followElsewhere(call, stop);
      if (reply) {
        yield reply;
        if (!signal.aborted) execution?.taken(index);
      } else if (!signal.aborted)
        throw new ConnectError('No result before the deadline', Code.DeadlineExceeded);
    } finally {
      if (!signal.aborted) detach();
    }
  }

  private async *answerNow(call: PreparedCall): AsyncGenerator<ExecuteToolEvent> {
    const startedAt = Date.now();
    yield acceptedEvent();
    try {
      const result = await answerUnkept(this.services, call);
      yield resultEvent(call.request.dispatchId, startedAt, { attempts: 1, result });
    } catch (error) {
      if (error instanceof ConnectError) throw error;
      // Nothing may be sent to a model before its sources are checked.
      throw new ConnectError(`Cannot answer ${call.request.apiName}: ${error}`, Code.Unavailable);
    }
  }

  /**
   * Whether this attempt was started, by anybody. Redis can lose a write it has just taken when it
   * fails over, so whatever only a started call leaves behind tells as well.
   */
  private async hasStarted({ id, index, store }: PreparedCall) {
    const [started, alive, reply] = await Promise.all([
      store.get(startedKey(id)),
      store.get(aliveKey(id)),
      readReply(store, id, index),
    ]);
    return started !== null || alive !== null || !!reply;
  }

  /** False when somebody else started it. */
  private noteStart({ id, request, store }: PreparedCall) {
    const life = Math.max(0, Number(request.deadlineMs) - Date.now()) + startedMs;
    return store.setNew(startedKey(id), '1', life);
  }

  private async followElsewhere({ id, index, store }: PreparedCall, stop: AbortSignal) {
    let heardAt = Date.now();
    while (!stop.aborted) {
      const claimed = await store.get(claimKey(id));
      const started = await store.get(startedKey(id));
      const alive = await store.get(aliveKey(id));
      if (claimed || alive) heardAt = Date.now();
      const reply = await readReply(store, id, index);
      if (reply) return reply;
      if (!claimed && !started && !alive)
        throw new ConnectError('The tool did not start', Code.Unavailable);
      // Go decides whether it may run once more.
      if (Date.now() - heardAt > silentMs)
        throw new ConnectError('The process that ran the tool is gone', Code.Aborted);
      await wait(pollMs, stop);
    }
  }

  /**
   * The `tool_cancelled` event. Reaches the replica that runs the call, and the
   * children the call waits for.
   */
  async cancel(parent: HostOperation, dispatchIds: string[]) {
    const { children, stores } = this.services;
    const store = stores.storeOf(parent);
    for (const id of dispatchIds) await store.set(cancelKey(id), '1', dayMs);
    await store.publish(JSON.stringify({ cancel: dispatchIds }));
    await children.stopStarted(parent, dispatchIds);
  }

  /** Whoever comes last, the start or the cancellation, sees the other one. */
  private startChild<T>(
    { operation, request, store }: PreparedCall,
    start: () => Promise<T>,
  ): Promise<T> {
    const { children } = this.services;
    const { dispatchId } = request;
    const cancelled = async () => (await store.get(cancelKey(dispatchId))) !== null;
    const work = async () => {
      if (await cancelled()) throw new Error('The call was cancelled');
      await keepParentCall(this.services, operation, request);
      const started = await start();
      await untilDone('stop the children of a cancelled call', async () => {
        if (await cancelled()) await children.stopStarted(operation, [dispatchId]);
      });
      return started;
    };
    const child = work();
    // A cancelled tool does not wait for its start.
    holdUntilSettled(child);
    return child;
  }

  /** Only to the stores of turns that have calls here, so that no other one has to be there. */
  private listen(store: HostStore) {
    const known = this.listening.get(store);
    if (known) return known;
    const listening = store
      .subscribe((message) => {
        const { cancel } = JSON.parse(message) as { cancel?: string[] };
        for (const execution of this.running.values())
          if (cancel?.includes(execution.dispatchId)) execution.cancel('Cancelled');
      })
      .catch((error) => {
        this.listening.delete(store);
        throw error;
      });
    this.listening.set(store, listening);
    return listening;
  }

  private async prepare(request: ExecuteToolRequest): Promise<PreparedCall> {
    const { db, deployment, stores } = this.services;
    const { dispatchId, turnId } = request;
    if (!dispatchId || !request.scope)
      throw new ConnectError('Incomplete tool call', Code.InvalidArgument);
    const operation = await loadOperation(db, turnId, request.scope);

    let continuation: Continuation | undefined;
    let runtime: Awaited<ReturnType<typeof openToolRuntime>>;
    try {
      runtime = await openToolRuntime(deployment, turnId, request.runtimeJson);
      if (request.continuation.length)
        continuation = await openContinuation(deployment, turnId, dispatchId, request.continuation);
    } catch (error) {
      throw new ConnectError(
        `Invalid tool call: ${(error as Error).message}`,
        Code.InvalidArgument,
      );
    }
    const visitor = runtime.run.principal?.actor?.shareVisitor;
    if (
      (visitor?.visitorUserId ?? '') !== (request.scope.visitor?.userId ?? '') ||
      (visitor?.shareId ?? '') !== (request.scope.visitor?.shareId ?? '')
    )
      throw new ConnectError('Turn belongs to another visitor', Code.PermissionDenied);

    const { run, step } = runtime;
    const common = {
      continuation,
      operation,
      request,
      run,
      step,
      store: stores.storeOf(operation),
    };
    if (continuation?.kind === 'mcp-open')
      return { ...common, id: continuation.executionId, index: continuation.index + 1 };
    // The sealed bytes differ each time, but Go returns the ones it stored.
    const part = continuation && Buffer.from(request.continuation).toString('base64');
    const id = sha256(JSON.stringify([dispatchId, step.attempt ?? 1, part]));
    return { ...common, id, index: 0 };
  }

  private start(call: PreparedCall) {
    const { request, store } = call;
    const execution = new ToolExecution(call.id, request.turnId, request.dispatchId, store);
    this.running.set(call.id, execution);
    const over = new AbortController();
    void this.beat(call, over.signal);
    // Neither this request nor its connection has to last as long as the tool,
    // but the process does, until the result was handed over.
    holdUntilSettled(
      this.run(execution, call)
        .catch((error) =>
          turnLog.error('Tool call failed', { dispatchId: request.dispatchId, error }),
        )
        .finally(() => {
          // Not before the reply is kept: whoever waits would take the call for lost.
          over.abort();
          this.running.delete(call.id);
          // The checks of an evaluation are registered again by its next call.
          const { turnId } = request;
          if (![...this.running.values()].some((other) => other.turnId === turnId))
            hookDispatcher.unregisterRuntimeToolHooks(turnId);
        }),
    );
  }

  /**
   * Tells the other replicas that this process still runs a call. That it was started is said again
   * each time: the first word of it may be lost, and once it is, the call would run twice.
   */
  private async beat(call: PreparedCall, over: AbortSignal) {
    const { id, store } = call;
    for (let pauseMs = secondBeatMs; !over.aborted; pauseMs = beatMs) {
      await Promise.all([store.set(aliveKey(id), '1', aliveMs), this.noteStart(call)]).catch(
        (error) => turnLog.warn('Cannot say that a tool still runs', { error }),
      );
      await wait(pauseMs, over);
    }
  }

  private async run(execution: ToolExecution, call: PreparedCall) {
    const { request, store } = call;
    const startedAt = Date.now();
    execution.limit(Number(request.deadlineMs));
    const watching = new AbortController();
    const watch = this.watchCancel(execution, store, watching.signal);
    let event: ExecuteToolEvent;
    try {
      event = await this.perform(execution, call, startedAt);
    } catch (error) {
      turnLog.error('Tool call failed', { dispatchId: request.dispatchId, error });
      const message = error instanceof Error ? error.message : String(error);
      event = resultEvent(request.dispatchId, startedAt, {
        aborted: execution.signal.aborted || undefined,
        attempts: 1,
        result: {
          content: message,
          error: { message },
          executionTime: Date.now() - startedAt,
          success: false,
        },
      });
    } finally {
      watching.abort();
      execution.limit(0);
      await watch;
    }

    const index = await execution.reply(event);
    // Only a result can be sent on its own. Anything else waits for the request
    // to be sent again.
    if (!(await execution.handedOver(index)) && event.kind.case === 'result')
      await returnResult(this.services, call.operation, request, call.id, event.kind.value);
  }

  /** A message can be missed while the connection to Redis is lost. */
  private async watchCancel(execution: ToolExecution, store: HostStore, stop: AbortSignal) {
    while (!stop.aborted && !execution.signal.aborted) {
      const cancelled = await store.get(cancelKey(execution.dispatchId)).catch(() => null);
      if (cancelled) return execution.cancel('Cancelled');
      await wait(cancelPollMs, stop);
    }
  }

  private async perform(
    execution: ToolExecution,
    call: PreparedCall,
    startedAt: number,
  ): Promise<ExecuteToolEvent> {
    const { children, db, deployment } = this.services;
    const { continuation, operation, request, run, step, store } = call;
    const { dispatchId, turnId } = request;
    const { signal } = execution;

    if (request.internal)
      return resultEvent(dispatchId, startedAt, {
        attempts: 1,
        result: await runInternalCall({ db, operation, request, run, step }),
      });
    if (continuation?.kind === 'shell')
      return resultEvent(dispatchId, startedAt, {
        attempts: 0,
        result: await shellExpired(db, operation, request, continuation.state),
      });

    // Visitors have no saved credentials.
    if (!continuation && !request.scope?.visitor)
      await renewCredentialGrants(db, operation, request);

    let answered: ToolCall['answered'];
    if (continuation?.kind === 'mcp') {
      const { question } = continuation;
      if (request.answerJson)
        try {
          answered = {
            ...(await answerMcpCall(db, operation, request, question)),
            deadline: Math.min(question.deadline, Date.now() + answeredMs),
          };
        } catch (error) {
          answered = { result: answerFailed(error) };
        }
      else answered = { result: unanswered };
    }

    let question: McpQuestion | undefined;
    const interaction: McpInteraction = {
      host: (deadline) => this.openQuestions(execution, call, deadline),
      onDevice: (device, work) =>
        withDeviceQuestions(
          store,
          { ...device, userId: operation.userId },
          this.openQuestions(execution, call, device.deadline),
          signal,
          work,
        ),
      suspend: (value) => {
        question = value;
      },
    };
    const reply = await this.oneBackgroundStart(call, async () =>
      runTool({
        answered,
        children: {
          ...children,
          startMember: (...params) => this.startChild(call, () => children.startMember(...params)),
          startSubAgent: (...params) =>
            this.startChild(call, () => children.startSubAgent(...params)),
        },
        cleared: (await store.get(clearedKey(dispatchId))) !== null,
        db,
        interaction,
        operation,
        request,
        run,
        signal,
        step,
      }),
    );
    if (reply.retry) await store.set(clearedKey(dispatchId), '1', dayMs);

    if (!reply.result.deferred) {
      const materials = reply.retry
        ? undefined
        : await materialsAfter(this.services, () => ({
            operation,
            request,
            result: reply.result,
            run,
            step,
          }));
      return resultEvent(dispatchId, startedAt, reply, materials);
    }
    if (question) {
      const asked = await describeQuestion(db, operation, request, question);
      await keepQuestion(store, dispatchId, asked);
      return deferredEvent({
        continuation: await sealContinuation(deployment, turnId, dispatchId, {
          kind: 'mcp',
          question,
        }),
        nextCheckMs: BigInt(question.deadline),
        reason: 'input',
        request: asked,
        row: reply.row,
      });
    }
    if (isShellWait(reply.row.state))
      return deferredEvent({
        continuation: await sealContinuation(deployment, turnId, dispatchId, {
          kind: 'shell',
          state: reply.row.state,
        }),
        nextCheckMs: BigInt(Date.now() + (reply.row.state.asyncShell.timeoutMs ?? 0)),
        reason: 'remote',
        row: reply.row,
      });
    const { anchors: members } = reply.row;
    // Before the reply, so that a lost process cannot leave a group without an end.
    if (members.some(({ settled }) => !settled))
      await untilDone('end a group action', () =>
        groupStarted(this.services, operation, dispatchId, request.scope!, {
          members,
          parentOperationId: operation.id,
          toolMessageId: request.toolMessageId,
        }),
      );
    return deferredEvent({
      childTurnId: reply.row.childTurnId,
      reason: 'child',
      row: reply.row,
    });
  }

  /** Lets a server ask while its call is open, one question after the other. */
  private openQuestions(
    execution: ToolExecution,
    call: PreparedCall,
    deadline: number,
  ): ReturnType<McpInteraction['host']> {
    const { db, deployment } = this.services;
    const { operation, request, store } = call;
    let last: Promise<unknown> = Promise.resolve();
    return {
      request: (question, { checkpoint, signal }) => {
        const ask = async () => {
          // Such a server only waits for the user to go on.
          const wordless =
            checkpoint &&
            !checkpoint.legacyUrl &&
            !Object.keys(checkpoint.inputRequired.inputRequests ?? {}).length;
          const requests: McpQuestion['requests'] = wordless ? {} : { input: question };
          const index = execution.nextReply;
          const asked = await describeQuestion(db, operation, request, { deadline, requests });
          await keepQuestion(store, request.dispatchId, asked);
          const event = deferredEvent({
            continuation: await sealContinuation(deployment, request.turnId, request.dispatchId, {
              executionId: execution.id,
              index,
              kind: 'mcp-open',
              requests,
            }),
            held: true,
            nextCheckMs: BigInt(deadline),
            reason: 'input',
            request: asked,
          });
          // The user's time does not count. The answer brings a new limit.
          execution.limit(0);
          await execution.reply(event);
          const answer = await execution.answer(index, signal);
          execution.limit(answer?.deadlineMs ?? 0);
          const responses = answer?.answers as Record<string, any> | undefined;
          return responses?.[wordless ? MCP_CONTINUATION_CONTROL : 'input'] ?? { action: 'cancel' };
        };
        const asked = last.then(ask, ask);
        last = asked;
        return asked;
      },
    };
  }

  private async answerOpenCall({ continuation, id, index, request, store }: PreparedCall) {
    if (continuation?.kind !== 'mcp-open') return;
    const deadlineMs = Number(request.deadlineMs);
    let answers: Record<string, unknown> | undefined;
    if (request.answerJson)
      try {
        answers = readAnswers(continuation.requests, request.answerJson);
      } catch (error) {
        turnLog.error('Invalid MCP answer', { dispatchId: request.dispatchId, error });
      }
    if (await readReply(store, id, index)) return;
    const taken = await handAnswer(store, id, continuation.index, { answers, deadlineMs });
    if (taken || (await readReply(store, id, index))) return;
    const result = answerFailed(lostConnection);
    await keepReply(
      store,
      id,
      index,
      resultEvent(request.dispatchId, Date.now(), { attempts: 0, result }),
    );
  }

  /**
   * The limit of background sub-agents counts the running ones, so each start
   * has to see the one before. The tool queues them within its own process, and
   * the calls of one batch can be on several.
   */
  private async oneBackgroundStart(
    { operation, request, store }: PreparedCall,
    start: () => Promise<ToolRunReply>,
  ): Promise<ToolRunReply> {
    if (!operation.topicId || !startsInBackground(request.argumentsJson)) return start();
    const key: HostKey = `tool:background:${operation.topicId}`;
    // The key expires by itself when its owner died.
    while (!(await store.setNew(key, request.dispatchId, 60_000))) await wait(100);
    try {
      return await start();
    } finally {
      if ((await store.get(key)) === request.dispatchId) await store.delete(key);
    }
  }
}

function timeout(ms: number): AbortSignal {
  const controller = new AbortController();
  void wait(ms).then(() => controller.abort());
  return controller.signal;
}

/** For work nobody else repeats. */
async function untilDone(name: string, work: () => Promise<void>) {
  for (let delayMs = 500; ; delayMs = Math.min(delayMs * 2, 30_000)) {
    try {
      return await work();
    } catch (error) {
      turnLog.error(`Cannot ${name} yet`, { error });
      await wait(delayMs);
    }
  }
}

const isShellWait = (state?: Record<string, unknown>): state is ShellWait =>
  isRecord(state?.asyncShell);

function startsInBackground(argumentsJson: string) {
  try {
    const parsed: unknown = JSON.parse(argumentsJson);
    return isRecord(parsed) && parsed.runInBackground === true;
  } catch {
    return false;
  }
}
