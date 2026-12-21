import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { AskUserBridge } from '@lobechat/heterogeneous-agents/askUser';
import {
  buildLobeHubMcpTools,
  CallerToolBridge,
  LobeBuiltinMcpServer,
} from '@lobechat/heterogeneous-agents/builtinMcp';
import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';
import type { HeteroBuiltinTools, HeteroCallerTool } from '@lobechat/types';

import { getTrpcClient } from '../../api/client';

/**
 * Start the run's `lobe_cc` MCP server — `ask_user_question` plus `lobehub_search` /
 * `lobehub_exec`, the run's agent's LobeHub tools called on the server with this run's
 * operation token — and write the `--mcp-config` file that points the agent at it.
 */
export const startLobeCcMcpServer = async (
  operationId: string,
  provider: 'claude-code' | 'qoder',
  callerToolOptions?: {
    builtinTools?: HeteroBuiltinTools;
    callerTools?: HeteroCallerTool[];
    emit: (event: AgentStreamEvent) => void;
  },
) => {
  const server = new LobeBuiltinMcpServer({
    extraTools: buildLobeHubMcpTools({
      exec: async (opId, input) =>
        (await getTrpcClient()).aiAgent.heteroToolExec.mutate({ ...input, operationId: opId }),
      search: async (opId, input) =>
        (await getTrpcClient()).aiAgent.heteroToolSearch.mutate({ ...input, operationId: opId }),
    }),
  });
  await server.start();
  const callerToolBridge = callerToolOptions?.callerTools?.length
    ? new CallerToolBridge(operationId, { emit: callerToolOptions.emit })
    : undefined;
  const bridge = server.registerOperation(
    operationId,
    new AskUserBridge(operationId, { identifier: provider, provider }),
    {
      builtinTools: callerToolOptions?.builtinTools,
      callerToolBridge,
      callerTools: callerToolOptions?.callerTools,
    },
  );
  const configPath = path.join(os.tmpdir(), `lobe-cc-mcp-${operationId}.json`);
  await writeFile(
    configPath,
    JSON.stringify({
      mcpServers: {
        lobe_cc: { alwaysLoad: true, type: 'http', url: server.urlForOperation(operationId) },
      },
    }),
    'utf8',
  );
  return { bridge, callerToolBridge, configPath, server };
};
