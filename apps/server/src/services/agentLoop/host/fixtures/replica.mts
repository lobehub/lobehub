// One LobeHub Server process for faults.process.test.ts; never imported by the
// application. Only the tools are replaced. The port, its authentication, the
// host service, Redis, the database and the shutdown are the real ones.
import { appendFileSync, existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';

import { McpInputRequiredError } from '@lobechat/mcp-elicitation/types';
import { Hono } from 'hono';

import { createInternalRpc } from '../../../../router-hono/internal-rpc';
import { startStandalone } from '../../../../router-hono/startStandalone';
import { mcpService } from '../../../mcp';
import { ToolExecutionService } from '../../../toolExecution';

/** What the tools did to the world. */
const did = (what: string) => appendFileSync(process.env.EFFECTS!, `${what}\n`);

const original = ToolExecutionService.prototype.executeTool;
ToolExecutionService.prototype.executeTool = async function (payload, context) {
  if (payload.type === 'mcp' || payload.apiName === 'callSubAgent')
    return original.call(this, payload, context);
  did('started');
  while (!existsSync(process.env.RELEASE!)) {
    if (context.abortSignal?.aborted) did('cancelled');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  did('finished');
  return { content: 'done', executionTime: 1, success: true } as never;
};
mcpService.callTool = async ({ elicitation }) => {
  const answers = elicitation?.continuation?.inputResponses as Record<string, any> | undefined;
  did(answers ? 'continued' : 'asked');
  if (answers) return { content: `hello ${answers.name.content.name}`, state: {}, success: true };
  throw new McpInputRequiredError({
    inputRequired: {
      inputRequests: {
        name: {
          method: 'elicitation/create',
          params: {
            message: 'Who?',
            requestedSchema: {
              properties: { name: { type: 'string' } },
              required: ['name'],
              type: 'object',
            },
          },
        },
      },
    },
    round: 1,
  } as never);
};

/** A request of the application that lasts, such as an answer that is still streamed. */
let finishStream = () => {};
const app = new Hono().get('/stream', () => {
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(new TextEncoder().encode('open'));
      finishStream = () => controller.close();
    },
  });
  return new Response(body);
});
process.on('message', () => finishStream());

const { internalServer, lifecycle, server } = await startStandalone(app, {
  env: { DEPLOY_PLATFORM: 'test', HONO_HOST: '127.0.0.1', HONO_PORT: '0', NODE_ENV: 'production' },
  internalRpc: { app: createInternalRpc()!.app, port: 0 },
  lifecycle: { drainDelayMs: 200, managementHost: '127.0.0.1', managementPort: 0 },
});
lifecycle!.markStarted();
const portOf = (it: typeof server) => (it.address() as AddressInfo).port;
process.send!({ applicationPort: portOf(server), port: portOf(internalServer!) });
