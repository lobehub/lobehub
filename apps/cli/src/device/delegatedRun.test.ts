import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ToolCallRequestMessage } from '@lobechat/device-gateway-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTask } from '../daemon/taskRegistry';
import { runDelegatedAgent } from './delegatedRun';

const operationId = 'op_go_' + 'e'.repeat(32);
const toolCallId =
  'delegate-' + createHash('sha256').update(operationId).digest('hex').slice(0, 32);
let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'delegated-cli-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('LOBEHUB_JWT', 'private-parent-value');
  vi.stubEnv('LOBEHUB_CLI_API_KEY', 'private-parent-value');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

function fixture() {
  const args = { agentType: 'codex', prompt: 'input-on-stdin', cwd: home, sessionId: randomUUID() };
  const request: ToolCallRequestMessage = {
    operationId,
    requestId: 'dispatch-local',
    completion: { toolCallId },
    timeout: 10_000,
    type: 'tool_call_request',
    toolCall: {
      identifier: 'lobe-heterogeneous-agent',
      apiName: 'runAgent',
      type: 'tool',
      arguments: JSON.stringify(args),
    },
  };
  const client = {
    sendToolCallResponse: vi.fn(),
    reportToolCallCompletion: vi.fn(async () => ({
      status: 'delivered' as const,
      operationId,
      toolCallId,
    })),
  };
  return { request, args, client };
}
describe('delegated agent process', () => {
  it('claims before spawn, retries the same failed HTTP exchange, repairs only the suffix, and seals before completion', async () => {
    const { request, args, client } = fixture();
    const batches: string[] = [];
    const modes: string[] = [];
    let credentialOk = true;
    const script = path.join(home, 'local-cli.mjs');
    await writeFile(
      script,
      `
      const op=process.argv[process.argv.indexOf('--operation-id')+1];
      let raw='';
      for await(const part of process.stdin)raw+=part;
      if(!raw.includes('input-on-stdin')||process.argv.includes('--topic')||process.argv.join(' ').includes('input-on-stdin')||
         process.env.LOBEHUB_JWT||process.env.LOBEHUB_CLI_API_KEY||!process.argv.includes('jsonl'))process.exit(3);
      const lines=[{chunkType:'text',content:'abc',snapshotMode:'replace',snapshotSeq:1},
         {chunkType:'text',content:'def',snapshotMode:'splice',snapshotOffset:3,snapshotSeq:2}];
      process.stdout.write(lines.map((data,index)=>JSON.stringify({data,type:'stream_chunk',operationId:op,stepIndex:0,timestamp:index})).join('\\n')+'\\n');
    `,
    );
    const server = createServer(async (req, res) => {
      let raw = '';
      for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      modes.push(body.mode);
      if (
        req.headers['x-api-key'] !== 'local-test' ||
        req.headers['x-workspace-id'] !== 'ws' ||
        req.url !== '/api/loop/v1/turns/' + operationId + '/external'
      )
        credentialOk = false;
      const json = (value: object) =>
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
      if (body.mode === 'claim') return json({ topicId: 'topic', sourceSeq: 0 });
      if (body.mode === 'batch') {
        batches.push(raw);
        if (batches.length === 1) {
          req.socket.destroy();
          return;
        }
        if (batches.length === 2) return json({ sourceSeq: 1, resyncSnapshots: ['text'] });
        return json({ sourceSeq: 2 });
      }
      return json({ sourceSeq: body.sourceSeq, finishReason: body.finishReason });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing local address');
    try {
      await runDelegatedAgent(
        request,
        {
          client,
          deviceId: 'device',
          workspaceId: 'ws',
          getAuth: () => ({
            serverUrl: 'http://127.0.0.1:' + address.port,
            tokenType: 'apiKey',
            token: 'local-test',
          }),
        },
        [script],
      );
      expect(credentialOk).toBe(true);
      expect(modes).toEqual(['claim', 'batch', 'batch', 'batch', 'finish']);
      expect(batches[0]).toEqual(batches[1]);
      expect(JSON.parse(batches[2]).events).toMatchObject([
        { sourceSeq: 2, event: { data: { snapshotMode: 'replace', content: 'abcdef' } } },
      ]);
      expect(client.sendToolCallResponse).toHaveBeenCalledExactlyOnceWith({
        requestId: request.requestId,
        result: { success: true, content: '', state: { completionWatch: true } },
      });
      expect(client.reportToolCallCompletion).toHaveBeenCalledExactlyOnceWith({
        operationId,
        toolCallId,
        result: {
          success: true,
          content: '',
          state: { sessionId: args.sessionId, sourceSeq: 2, finishReason: 'stop' },
        },
      });
      expect(getTask(operationId)).toBeUndefined();
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
  it('rejects commands, alternate sessions, and non-account tokens before starting any process', async () => {
    const { request, args, client } = fixture();
    const settings = {
      client,
      deviceId: 'device',
      getAuth: () => ({
        serverUrl: 'http://127.0.0.1:1',
        tokenType: 'serviceToken' as const,
        token: 'denied',
      }),
    };
    await expect(
      runDelegatedAgent(
        {
          ...request,
          toolCall: {
            ...request.toolCall,
            arguments: JSON.stringify({ ...args, command: 'other' }),
          },
        },
        settings,
      ),
    ).rejects.toBeDefined();
    await expect(
      runDelegatedAgent({ ...request, completion: { toolCallId: 'wrong' } }, settings),
    ).rejects.toThrow('Invalid delegated');
    await expect(runDelegatedAgent(request, settings)).rejects.toThrow('not acknowledged');
    expect(client.sendToolCallResponse).not.toHaveBeenCalled();
    expect(client.reportToolCallCompletion).not.toHaveBeenCalled();
  });
  it('cancels the active child on timeout and seals an interrupted cursor', async () => {
    const { request, client, args } = fixture();
    const script = path.join(home, 'wait.mjs');
    await writeFile(script, 'process.stdin.resume();setInterval(()=>{},500);');
    const server = createServer(async (req, res) => {
      let raw = '';
      for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          sourceSeq: 0,
          topicId: 'topic',
          finishReason: body.finishReason,
        }),
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing local address');
    try {
      await runDelegatedAgent(
        { ...request, timeout: 80 },
        {
          client,
          deviceId: 'device',
          getAuth: () => ({
            serverUrl: 'http://127.0.0.1:' + address.port,
            tokenType: 'jwt',
            token: 'local-test',
          }),
        },
        [script],
      );
      expect(client.reportToolCallCompletion).toHaveBeenCalledExactlyOnceWith({
        operationId,
        toolCallId,
        result: {
          success: false,
          content: '',
          state: { sessionId: args.sessionId, sourceSeq: 0, finishReason: 'interrupted' },
        },
      });
      expect(getTask(operationId)).toBeUndefined();
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
