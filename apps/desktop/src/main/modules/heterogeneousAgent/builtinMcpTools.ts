import type { McpExtraTool } from '@lobechat/heterogeneous-agents/builtinMcp';
import { buildLobeHubMcpTools } from '@lobechat/heterogeneous-agents/builtinMcp';

import { type BrowserMcpToolHandler, buildBrowserMcpTools } from './browserMcpTools';
import { callLambdaMutation, type RemoteServerAuth } from './fileStorePort';

/** The conversation a desktop run answers in, as the run registered it. */
export interface BuiltinMcpRunBinding {
  agentId?: string;
  topicId?: string;
}

/**
 * Call the server's LobeHub tool bridge for a run. A desktop run has no server operation row,
 * so it names its conversation (agent + topic) from the run binding; the server re-checks that
 * this signed-in session may use it.
 */
const callLobeHubTool = async <T>(
  auth: RemoteServerAuth,
  binding: BuiltinMcpRunBinding | undefined,
  procedure: 'aiAgent.heteroToolExec' | 'aiAgent.heteroToolSearch',
  operationId: string,
  input: object,
): Promise<T> => {
  if (!binding?.agentId) {
    throw new Error('LobeHub tools are not available for this run (no agent binding).');
  }
  const [serverUrl, accessToken] = await Promise.all([auth.getServerUrl(), auth.getAccessToken()]);
  if (!serverUrl || !accessToken) {
    throw new Error('LobeHub tools need a signed-in LobeHub account on this desktop.');
  }
  return callLambdaMutation<T>({ accessToken, serverUrl }, procedure, {
    ...input,
    agentId: binding.agentId,
    operationId,
    topicId: binding.topicId,
  });
};

/**
 * The extra tools the desktop's `lobe_cc` MCP server mounts beside `ask_user_question`:
 * in-app browser control (the browser sidebar, hetero path), and `lobehub_search` /
 * `lobehub_exec`, the run's agent's LobeHub tools run on the server under the signed-in session.
 */
export const buildDesktopBuiltinMcpTools = (
  auth: RemoteServerAuth,
  bindings: ReadonlyMap<string, BuiltinMcpRunBinding>,
  runBrowserTool: BrowserMcpToolHandler,
): McpExtraTool[] => [
  ...buildBrowserMcpTools(runBrowserTool),
  ...buildLobeHubMcpTools({
    exec: (operationId, input) =>
      callLobeHubTool(
        auth,
        bindings.get(operationId),
        'aiAgent.heteroToolExec',
        operationId,
        input,
      ),
    search: (operationId, input) =>
      callLobeHubTool(
        auth,
        bindings.get(operationId),
        'aiAgent.heteroToolSearch',
        operationId,
        input,
      ),
  }),
];
