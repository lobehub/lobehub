import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { AskUserBridge } from '@lobechat/heterogeneous-agents/askUser';
import {
  buildLobeHubMcpTools,
  LobeBuiltinMcpServer,
} from '@lobechat/heterogeneous-agents/builtinMcp';

import { getTrpcClient } from '../../api/client';

/**
 * Start the run's `lobe_cc` MCP server — `ask_user_question` plus `lobehub_search` /
 * `lobehub_exec`, the run's agent's LobeHub tools called on the server with this run's
 * operation token — and write the `--mcp-config` file that points the agent at it.
 *
 * `runOperationId` names the server operation the tools act for. A prewarmed agent
 * mounts the server under a placeholder id before its run exists, and its tools may
 * only be called once the claim has named the run.
 */
export const startLobeCcMcpServer = async (
  operationId: string,
  provider: 'claude-code' | 'qoder',
  runOperationId: () => string = () => operationId,
) => {
  const server = new LobeBuiltinMcpServer({
    extraTools: buildLobeHubMcpTools({
      exec: async (_opId, input) =>
        (await getTrpcClient()).aiAgent.heteroToolExec.mutate({
          ...input,
          operationId: runOperationId(),
        }),
      search: async (_opId, input) =>
        (await getTrpcClient()).aiAgent.heteroToolSearch.mutate({
          ...input,
          operationId: runOperationId(),
        }),
    }),
  });
  await server.start();
  const bridge = server.registerOperation(
    operationId,
    new AskUserBridge(operationId, { identifier: provider, provider }),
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
  return { bridge, configPath, server };
};
