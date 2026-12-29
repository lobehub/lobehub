import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { AskUserBridge } from '@lobechat/heterogeneous-agents/askUser';
import {
  buildHandMcpTools,
  buildLobeHubMcpTools,
  CallerToolBridge,
  LobeBuiltinMcpServer,
} from '@lobechat/heterogeneous-agents/builtinMcp';
import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';
import type { HeteroBuiltinTools, HeteroCallerTool, HeteroHandToolsMode } from '@lobechat/types';

import { getTrpcClient } from '../../api/client';

/**
 * Start the run's `lobe_cc` MCP server — `ask_user_question` plus `lobehub_search` /
 * `lobehub_exec` (and, in Brain-Hand mode, direct Hand file/shell MCP tools) —
 * and write the `--mcp-config` file that points the agent at it.
 *
 * `runOperationId` names the server operation the tools act for. A prewarmed agent
 * mounts the server under a placeholder id before its run exists, and its tools may
 * only be called once the claim has named the run.
 */
export const startLobeCcMcpServer = async (
  operationId: string,
  provider: 'claude-code' | 'qoder',
  callerToolOptions?: {
    builtinTools?: HeteroBuiltinTools;
    callerTools?: HeteroCallerTool[];
    emit?: (event: AgentStreamEvent) => void;
    handTools?: HeteroHandToolsMode;
    runOperationId?: () => string;
  },
) => {
  const resolveOpId = (opId: string) => callerToolOptions?.runOperationId?.() ?? opId;
  const port = {
    exec: async (
      opId: string,
      input: { api: string; arguments?: Record<string, unknown>; identifier: string },
    ) =>
      (await getTrpcClient()).aiAgent.heteroToolExec.mutate({
        ...input,
        operationId: resolveOpId(opId),
      }),
    search: async (opId: string, input: { category?: string; limit?: number; query?: string }) =>
      (await getTrpcClient()).aiAgent.heteroToolSearch.mutate({
        ...input,
        operationId: resolveOpId(opId),
      }),
  };
  const server = new LobeBuiltinMcpServer({
    extraTools: buildLobeHubMcpTools(port),
  });
  await server.start();
  const callerToolBridge =
    callerToolOptions?.callerTools?.length && callerToolOptions.emit
      ? new CallerToolBridge(operationId, { emit: callerToolOptions.emit })
      : undefined;
  const handExtraTools = callerToolOptions?.handTools
    ? buildHandMcpTools(port, callerToolOptions.handTools)
    : undefined;
  const bridge = server.registerOperation(
    operationId,
    new AskUserBridge(operationId, { identifier: provider, provider }),
    {
      builtinTools: callerToolOptions?.builtinTools,
      callerToolBridge,
      callerTools: callerToolOptions?.callerTools,
      extraTools: handExtraTools,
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
