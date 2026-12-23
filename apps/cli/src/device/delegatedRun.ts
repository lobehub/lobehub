import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';

import type {
  GatewayClient,
  LoopDeviceCredential,
  ToolCallRequestMessage,
} from '@lobechat/device-gateway-client';
import { appendAttachedFilesToPrompt } from '@lobechat/heterogeneous-agents';
import {
  buildHeteroExecStdinPayload,
  HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV,
  stripInheritedRunIdentity,
} from '@lobechat/heterogeneous-agents/protocol';
import { LocalExecutionHeterogeneousAgentTypeSchema } from '@lobechat/types';
import { z } from 'zod';

import { CLI_API_KEY_ENV_NAMES } from '../constants/auth';
import { getTask, removeTask, saveTask } from '../daemon/taskRegistry';
import { resolveSpawnLogin } from './agentRun';
import { cancelAgentRun, isAgentRunStopRequested, registerAgentRun } from './agentRunRegistry';
import { forwardSteering } from './delegatedSteering';
import { DelegatedTransport, type Finish } from './delegatedTransport';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const input = z
  .object({
    agentType: LocalExecutionHeterogeneousAgentTypeSchema,
    sessionId: z.string().uuid(),
    prompt: z.string(),
    fileIds: z.array(z.string().min(1)).optional(),
    systemPrompt: z.string().optional(),
    cwd: z.string().min(1).max(4096).optional(),
    model: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[^-\s][^\r\n]*$/)
      .optional(),
    resumeSessionId: z
      .string()
      .regex(/^[\w.][.\w-]{0,127}$/)
      .optional(),
  })
  .strict();
type Settings = {
  client: Pick<GatewayClient, 'sendToolCallResponse' | 'reportToolCallCompletion'>;
  getAuth: () => LoopDeviceCredential;
  deviceId: string;
  workspaceId?: string;
};

async function consume(stream: Readable, transport: DelegatedTransport) {
  stream.setEncoding('utf8');
  let partial = '';
  for await (const chunk of stream) {
    partial += chunk;
    let next = partial.indexOf('\n');
    while (next >= 0) {
      const line = partial.slice(0, next).trim();
      partial = partial.slice(next + 1);
      if (line) await transport.append(line);
      next = partial.indexOf('\n');
    }
    if (Buffer.byteLength(partial) > 512 * 1024)
      throw new Error('External event exceeds byte limit');
    await transport.flush();
  }
  if (partial.trim()) await transport.append(partial.trim());
  await transport.flush();
}

function stopGroup(pid: number) {
  if (process.platform === 'win32') return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    /* The group has exited. */
  }
}

/** Only the host's immutable dispatch can reach the local CLI. No raw command,
 * extra flags, executable path or environment come from it. The login the user
 * picked arrives with the claim, reaches the child's environment only and is
 * never logged or saved. */
export async function runDelegatedAgent(
  request: ToolCallRequestMessage,
  { client, deviceId, getAuth, workspaceId }: Settings,
  entrypoint: readonly string[] = [...process.execArgv, path.resolve(process.argv[1])],
) {
  const { operationId, requestId, toolCall, completion } = request;
  if (
    !operationId ||
    !/^op_go_[\da-f]{32}$/.test(operationId) ||
    completion?.toolCallId !== 'delegate-' + digest(operationId).slice(0, 32) ||
    toolCall.identifier !== 'lobe-heterogeneous-agent' ||
    toolCall.apiName !== 'runAgent' ||
    (toolCall.type ?? 'tool') !== 'tool' ||
    toolCall.params ||
    Buffer.byteLength(toolCall.arguments) > 256 * 1024
  )
    throw new Error('Invalid delegated agent request');
  const args = input.parse(JSON.parse(toolCall.arguments));
  if (
    (!args.prompt.trim() && !args.fileIds?.length) ||
    Object.values(args)
      .flat()
      .some((value) => value?.includes('\0'))
  )
    throw new Error('Invalid delegated field');
  const transport = new DelegatedTransport({
    argsDigest: digest(toolCall.arguments),
    dispatchId: requestId,
    deviceId,
    getAuth,
    operationId,
    sessionId: args.sessionId,
    workspaceId,
  });
  const { attachments, login, topicId } = await transport.claim();
  let pending = false;
  let finishReason: Finish = 'error';
  let pid: number | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined,
    deadline: ReturnType<typeof setTimeout> | undefined;
  let stopping: Promise<void> | undefined;
  let active = true;
  const stop = async () => {
    if (!active) return;
    transport.interrupted = true;
    if (!stopping)
      stopping = (async () => {
        const result = await cancelAgentRun(operationId, 'SIGTERM');
        if (pid && !result?.exited) stopGroup(pid);
      })();
    await stopping;
  };
  try {
    if (args.fileIds?.length) {
      const received = new Set(
        [...(attachments?.images ?? []), ...(attachments?.files ?? [])].map((entry) => entry.id),
      );
      if (args.fileIds.some((id) => !received.has(id)))
        throw new Error('External attachments unavailable');
    }
    const { agentType, cwd, model, prompt, resumeSessionId, systemPrompt } = args;
    const dir = cwd ?? homedir();
    if (!path.isAbsolute(dir)) throw new Error('External working directory must be absolute');
    const stdin = buildHeteroExecStdinPayload({
      imageList: attachments?.images,
      prompt: appendAttachedFilesToPrompt(prompt, attachments?.files),
      systemPrompt,
      isNewSession: !resumeSessionId,
      denyToolPermissions: true,
    });
    const account = await resolveSpawnLogin({ agentType, ...login });
    if (account.kind === 'reject') {
      await transport.append(
        JSON.stringify({
          data: { message: account.reason },
          operationId,
          stepIndex: 0,
          timestamp: Date.now(),
          type: 'error',
        }),
      );
      await transport.flush();
      throw new Error('External login unavailable');
    }
    const env = stripInheritedRunIdentity(process.env);
    for (const key of [
      ...CLI_API_KEY_ENV_NAMES,
      ...(account.unsetEnv ?? []),
      'LOBEHUB_JWT',
      'LOBEHUB_SERVER',
      'LOBEHUB_SERVICE_TOKEN',
      'LOBEHUB_OPERATION_ID',
    ])
      delete env[key];
    const child = spawn(
      process.execPath,
      [
        ...entrypoint,
        'hetero',
        'exec',
        '--type',
        agentType,
        '--operation-id',
        operationId,
        '--render',
        'jsonl',
        '--input-json',
        '-',
        '--cwd',
        dir,
        ...(model ? ['--model', model] : []),
        ...(resumeSessionId ? ['--resume', resumeSessionId] : []),
      ],
      {
        cwd: dir,
        detached: true,
        env: { ...env, ...account.env, [HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV]: '1' },
        stdio: ['pipe', 'pipe', 'ignore', 'ipc'],
        windowsHide: true,
      },
    );
    forwardSteering(child, transport);
    const exited = new Promise<number | null>((resolve) => {
      child.once('close', (code) => resolve(code));
      child.once('error', () => resolve(null));
    });
    await once(child, 'spawn');
    registerAgentRun(operationId, child);
    pid = child.pid;
    if (!pid || !child.stdin || !child.stdout) throw new Error('Missing external process pipes');
    saveTask({
      pid,
      operationId,
      taskId: operationId,
      agentType,
      topicId,
      workspaceId,
      startedAt: new Date().toISOString(),
    });
    let writingFailed = false;
    child.stdin.on('error', () => {
      writingFailed = true;
      void stop();
    });
    child.stdin.end(stdin);
    client.sendToolCallResponse({
      requestId,
      result: { success: true, content: '', state: { completionWatch: true } },
    });
    pending = true;
    let probing = false;
    heartbeat = setInterval(() => {
      if (probing || !active) return;
      probing = true;
      void transport
        .probe()
        .then((shouldStop) => {
          if (shouldStop) return stop();
        })
        .catch(stop)
        .finally(() => {
          probing = false;
        });
    }, 5000);
    deadline = setTimeout(() => void stop(), Math.min(3_600_000, request.timeout || 3_600_000));
    await consume(child.stdout, transport);
    const code = await exited;
    if (code === 0 && transport.sourceSeq && !transport.sawError && !writingFailed)
      finishReason = 'stop';
    if (code === 130 || code === 143 || isAgentRunStopRequested(operationId))
      transport.interrupted = true;
  } catch {
    if (pid) await stop();
  } finally {
    active = false;
    clearInterval(heartbeat);
    clearTimeout(deadline);
    await stopping;
    if (pid && getTask(operationId)?.pid === pid) {
      stopGroup(pid);
      removeTask(operationId);
    }
  }
  if (transport.interrupted) finishReason = 'interrupted';
  try {
    const result = await transport.seal(finishReason);
    // The durable host already owns this receipt. Losing this advisory
    // notification never restarts a process or opens another follow-up turn.
    if (pending)
      await client
        .reportToolCallCompletion({ operationId, toolCallId: completion.toolCallId, result })
        .catch(() => undefined);
    else client.sendToolCallResponse({ requestId, result });
  } finally {
    transport.close();
  }
}
