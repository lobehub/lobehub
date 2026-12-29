import type {
  McpElicitationCall,
  McpElicitationCheckpoint,
  McpElicitationHost,
  McpElicitationRequest,
  McpElicitationResponse,
} from '@lobechat/mcp-elicitation/types';

import type { HostKey, HostStore } from '@/server/services/redis/agentRuntimeHost';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import { pollMs, wait } from './execution';

/**
 * An MCP server on the user's device asks while its call runs there. The device
 * reports the question to any replica, and only the one that runs the call can
 * pass it on to Go. They meet in the store until the deadline of the call.
 */
interface DeviceCall {
  deadline: number;
  identity: McpElicitationCall['identity'];
  userId: string;
  workspaceId?: string;
}

interface DeviceQuestion {
  checkpoint?: McpElicitationCheckpoint;
  request: McpElicitationRequest;
}

const callKey = ({ identity }: Pick<DeviceCall, 'identity'>): HostKey =>
  `tool:device-call:${identity.operationId}:${identity.assistantMessageId}:${identity.toolCallId}`;
const questionKey = (call: DeviceCall, index: number): HostKey =>
  `${callKey(call)}:question:${index}`;
const answerKey = (call: DeviceCall, index: number): HostKey => `${callKey(call)}:answer:${index}`;

const cancelled: McpElicitationResponse = { action: 'cancel' };
const left = ({ deadline }: DeviceCall) => deadline - Date.now();

/** Who may speak for the call, and about which tool. */
const ownerOf = ({ identity, userId, workspaceId }: DeviceCall) =>
  JSON.stringify([
    userId,
    workspaceId ?? null,
    identity.identifier,
    identity.apiName,
    identity.toolMessageId ?? null,
  ]);

/** The first answer counts. The device leaves `cancel` when it stops waiting. */
const answer = (
  store: HostStore,
  call: DeviceCall,
  index: number,
  response: McpElicitationResponse,
) => store.setNew(answerKey(call, index), JSON.stringify(response), left(call));

/** Passes on what the device asks while `run` waits for its result. Nobody asks after `stop`. */
export async function withDeviceQuestions<T>(
  store: HostStore,
  call: DeviceCall,
  host: McpElicitationHost,
  stop: AbortSignal,
  run: () => Promise<T>,
): Promise<T> {
  const ended = new AbortController();
  await store.set(callKey(call), ownerOf(call), left(call));
  // Without its key, whoever still asks for the call gets `cancel`.
  const passing = passOn(store, call, host, AbortSignal.any([ended.signal, stop]))
    .finally(() => store.delete(callKey(call)))
    .catch((error) => turnLog.error('Cannot pass on what a device asks', { error }));
  try {
    return await run();
  } finally {
    ended.abort();
    await passing;
  }
}

async function passOn(
  store: HostStore,
  call: DeviceCall,
  host: McpElicitationHost,
  ended: AbortSignal,
) {
  for (let index = 0; !ended.aborted;) {
    const asked = await store.get(questionKey(call, index));
    if (asked === null) {
      await wait(pollMs, ended);
      continue;
    }
    const { checkpoint, request } = JSON.parse(asked) as DeviceQuestion;
    const answered = async () => (await store.get(answerKey(call, index))) !== null;
    if (!(await answered())) {
      const given = new AbortController();
      const signal = AbortSignal.any([ended, given.signal]);
      const response = host
        .request(request, { checkpoint, signal })
        .catch((error) => {
          turnLog.error('Cannot ask what a device asks', { error });
          return cancelled;
        })
        .finally(() => given.abort());
      while (!signal.aborted) {
        await wait(pollMs, signal);
        if (!signal.aborted && (await answered())) given.abort();
      }
      await answer(store, call, index, await response);
    }
    index += 1;
  }
}

/** False when another process of the device has this call. */
export async function claimDeviceCall(
  store: HostStore,
  call: DeviceCall,
  producerId: string,
  fingerprint: string,
): Promise<boolean> {
  await assertDeviceCall(store, call);
  if (left(call) <= 0) return false;
  const key: HostKey = `${callKey(call)}:producer`;
  const claim = `${producerId}:${fingerprint}`;
  return (await store.setNew(key, claim, left(call))) || (await store.get(key)) === claim;
}

/** Asks the user, and waits for the answer as long as the call may take. */
export async function askFromDevice(
  store: HostStore,
  call: DeviceCall,
  question: DeviceQuestion,
  signal: AbortSignal,
): Promise<McpElicitationResponse> {
  await assertDeviceCall(store, call);
  const value = JSON.stringify(question);
  let index = 0;
  while (!(await store.setNew(questionKey(call, index), value, left(call)))) index += 1;
  try {
    while (!signal.aborted && left(call) > 0) {
      const response = await store.get(answerKey(call, index));
      if (response !== null) return JSON.parse(response) as McpElicitationResponse;
      if ((await store.get(callKey(call))) === null) break;
      await wait(pollMs, signal);
    }
    return cancelled;
  } finally {
    await answer(store, call, index, cancelled);
  }
}

async function assertDeviceCall(store: HostStore, call: DeviceCall) {
  if ((await store.get(callKey(call))) !== ownerOf(call))
    throw new Error('MCP tool call does not belong to this conversation');
}
