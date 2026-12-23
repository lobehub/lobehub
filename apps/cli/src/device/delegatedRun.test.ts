import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ToolCallRequestMessage } from '@lobechat/device-gateway-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTask } from '../daemon/taskRegistry';
import { runDelegatedAgent } from './delegatedRun';
import { DelegatedTransport } from './delegatedTransport';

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
  it('forwards a scoped steer by IPC, with images and cancellation but without credentials in the child', async () => {
    const { request, client } = fixture();
    const script = path.join(home, 'steering-child.mjs');
    await writeFile(
      script,
      `
      import {randomUUID} from 'node:crypto';
      import {once} from 'node:events';
      for await (const _ of process.stdin) {}
      if(process.env.LOBEHUB_JWT || process.env.LOBEHUB_CLI_API_KEY) process.exit(3);
      const exchange = async body => {
        const id = randomUUID();
        process.send({id,body});
        const [answer] = await once(process, 'message');
        if(answer.id !== id || !answer.steering) process.exit(4);
        return answer.steering;
      };
      const poll = {mode:'steer',acceptsControl:true,acceptsImages:true};
      const {message} = await exchange(poll);
      if(message.imageList[0].id!=='pic' || message.content!=='follow') process.exit(5);
      const {control} = await exchange(poll);
      await exchange({mode:'steerControl',controlId:control.id,report:{status:'ok',data:{cancelled:true}}});
      await exchange({mode:'returnSteer',messageId:message.messageId});
      const operationId = process.argv[process.argv.indexOf('--operation-id')+1];
      console.log(JSON.stringify({type:'stream_start',operationId,stepIndex:0,timestamp:1,data:{}}));
    `,
    );
    const bodies: Record<string, unknown>[] = [];
    const control = {
      id: randomUUID(),
      command: 'cancel_steer',
      createdAt: Date.now(),
      params: { messageId: 'msg-a' },
    };
    const message = {
      content: 'follow',
      messageId: 'msg-a',
      imageList: [{ id: 'pic', url: '/image' }],
    };
    const server = createServer(async (req, res) => {
      let raw = '';
      for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      bodies.push(body);
      const steering =
        body.mode === 'steer'
          ? bodies.length === 2
            ? { message }
            : { message: null, control }
          : undefined;
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          steering,
          topicId: 'topic',
          sourceSeq: body.mode === 'batch' ? 1 : (body.sourceSeq ?? 0),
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
        request,
        {
          client,
          deviceId: 'device',
          getAuth: () => ({
            serverUrl: 'http://127.0.0.1:' + address.port,
            tokenType: 'apiKey',
            token: 'local-test',
          }),
        },
        [script],
      );
      expect(bodies.map(({ mode }) => mode)).toEqual([
        'claim',
        'steer',
        'steer',
        'steerControl',
        'returnSteer',
        'batch',
        'finish',
      ]);
      expect(new Set(bodies.map(({ producerId }) => producerId)).size).toBe(1);
      expect(bodies.at(-1)).toMatchObject({ finishReason: 'stop' });
    } finally {
      server.close();
    }
  });

  it('claims before spawn, retries the same failed HTTP exchange, repairs only the suffix, and seals before completion', async () => {
    const { request, args, client } = fixture();
    request.toolCall.arguments = JSON.stringify({ ...args, fileIds: ['picture', 'note'] });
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
      if(!raw.includes('fixture.invalid/image')||!raw.includes('fixture.invalid/note')||process.argv.join(' ').includes('fixture.invalid'))process.exit(4);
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
      if (body.mode === 'claim')
        return json({
          topicId: 'topic',
          sourceSeq: 0,
          attachments: {
            images: [
              {
                id: 'picture',
                url: 'https://fixture.invalid/image?X-Amz-Signature=fixture-private',
              },
            ],
            files: [
              {
                id: 'note',
                name: 'note.txt',
                fileType: 'text/plain',
                size: 9,
                url: 'https://fixture.invalid/note?X-Amz-Signature=fixture-private',
              },
            ],
          },
        });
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
      expect(batches.join('')).not.toContain('fixture.invalid');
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
  describe('with a login the host returned', () => {
    const run = async (login: object, agentType = 'codex') => {
      const { request, args, client } = fixture();
      request.toolCall.arguments = JSON.stringify({ ...args, agentType });
      const seen = path.join(home, 'env.json');
      const script = path.join(home, 'login-child.mjs');
      await writeFile(
        script,
        `
        import {writeFileSync} from 'node:fs';
        for await (const _ of process.stdin) {}
        writeFileSync(${JSON.stringify(seen)}, JSON.stringify({env:process.env,argv:process.argv}));
        const operationId = process.argv[process.argv.indexOf('--operation-id')+1];
        console.log(JSON.stringify({type:'stream_start',operationId,stepIndex:0,timestamp:1,data:{}}));
      `,
      );
      const bodies: any[] = [];
      const server = createServer(async (req, res) => {
        let raw = '';
        for await (const part of req) raw += part;
        const body = JSON.parse(raw);
        bodies.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            ...(body.mode === 'claim' && { login }),
            finishReason: body.finishReason,
            sourceSeq: body.events?.at(-1).sourceSeq ?? body.sourceSeq ?? 0,
            topicId: 'topic',
          }),
        );
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const { port } = server.address() as { port: number };
      try {
        await runDelegatedAgent(
          request,
          {
            client,
            deviceId: 'device',
            getAuth: () => ({
              serverUrl: 'http://127.0.0.1:' + port,
              token: 'local-test',
              tokenType: 'apiKey',
            }),
          },
          [script],
        );
      } finally {
        server.close();
      }
      const child = await readFile(seen, 'utf8').then(JSON.parse, () => undefined);
      return { bodies, child, client };
    };
    const secret = {
      baseUrl: 'https://relay.invalid',
      expiresAt: '2999-01-01T00:00:00.000Z',
      token: 'plan-run-token',
      type: 'anthropic-relay',
    };

    it('runs the agent with it, in the environment only', async () => {
      vi.stubEnv('ANTHROPIC_API_KEY', 'own-key');
      const { bodies, child, client } = await run(
        { runCredential: { provider: 'claude-code', secret } },
        'claude-code',
      );
      expect(bodies[0]).toMatchObject({ acceptsLogin: true, mode: 'claim' });
      expect(child.env).toMatchObject({
        ANTHROPIC_AUTH_TOKEN: 'plan-run-token',
        ANTHROPIC_BASE_URL: 'https://relay.invalid',
      });
      expect(child.env).not.toHaveProperty('ANTHROPIC_API_KEY');
      const reported = JSON.stringify([
        child.argv,
        bodies,
        client.sendToolCallResponse.mock.calls,
        client.reportToolCallCompletion.mock.calls,
      ]);
      expect(reported).not.toContain('plan-run-token');
      expect(bodies.at(-1)).toMatchObject({ finishReason: 'stop', mode: 'finish' });
    });

    it('says why and starts nothing when it cannot be used', async () => {
      const { bodies, child } = await run(
        {
          runCredential: {
            provider: 'claude-code',
            secret: { ...secret, expiresAt: '2001-01-01T00:00:00.000Z' },
          },
        },
        'claude-code',
      );
      expect(child).toBeUndefined();
      expect(bodies[1].events).toMatchObject([
        { event: { data: { message: expect.stringContaining('expired') }, type: 'error' } },
      ]);
      expect(bodies.at(-1)).toMatchObject({ finishReason: 'error', mode: 'finish' });
    });
  });
  it('closes a claim with incomplete attachments without running the child', async () => {
    const { request, args, client } = fixture();
    request.toolCall.arguments = JSON.stringify({ ...args, fileIds: ['missing'] });
    const claim = vi
      .spyOn(DelegatedTransport.prototype, 'claim')
      .mockResolvedValue({ attachments: undefined, topicId: 'topic' });
    const result = {
      success: false,
      content: '',
      state: { sessionId: args.sessionId, sourceSeq: 0, finishReason: 'error' as const },
    };
    const seal = vi.spyOn(DelegatedTransport.prototype, 'seal').mockResolvedValue(result);
    try {
      await runDelegatedAgent(
        request,
        {
          client,
          deviceId: 'device',
          getAuth: () => ({
            serverUrl: 'http://127.0.0.1',
            tokenType: 'apiKey',
            token: 'local-test',
          }),
        },
        [path.join(home, 'unavailable.mjs')],
      );
      expect(seal).toHaveBeenCalledExactlyOnceWith('error');
      expect(client.sendToolCallResponse).toHaveBeenCalledExactlyOnceWith({
        requestId: request.requestId,
        result,
      });
      expect(client.reportToolCallCompletion).not.toHaveBeenCalled();
    } finally {
      claim.mockRestore();
      seal.mockRestore();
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
