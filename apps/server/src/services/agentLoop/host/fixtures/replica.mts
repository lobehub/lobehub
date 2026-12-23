// One LobeHub Server process for faults.process.test.ts; never imported by the
// application. Only the tools are replaced. The route, its authentication, the
// host service, Redis, the database and the shutdown are the real ones.
import { appendFileSync, existsSync } from 'node:fs';

import { McpInputRequiredError } from '@lobechat/mcp-elicitation/types';
import { Hono } from 'hono';

import { agentLoop } from '../../../../router-hono/agentLoop';
import { startStandalone } from '../../../../router-hono/startStandalone';
import { requestScope } from '../../../../utils/requestScope';
import { mcpService } from '../../../mcp';
import { ToolExecutionService } from '../../../toolExecution';

/** What the tools did to the world. */
const did = (what: string) => appendFileSync(process.env.EFFECTS!, `${what}\n`);

const original = ToolExecutionService.prototype.executeTool;
ToolExecutionService.prototype.executeTool = async function (payload, context) {
  if (payload.type === 'mcp') return original.call(this, payload, context);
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

const { lifecycle, server } = await startStandalone(
  new Hono().use('*', requestScope()).all('*', agentLoop),
  {
    env: { DEPLOY_PLATFORM: 'test', HONO_HOST: '127.0.0.1', HONO_PORT: '0', NODE_ENV: 'production' },
    lifecycle: { drainDelayMs: 200, managementHost: '127.0.0.1', managementPort: 0 },
  },
);
lifecycle!.markStarted();
const address = server.address();
process.send!({ port: typeof address === 'object' && address ? address.port : 0 });
