import { randomUUID } from 'node:crypto';

import type { LobeToolManifest } from '@lobechat/context-engine';
import type { McpElicitationContinuation } from '@lobechat/mcp-elicitation';
import { validateMcpElicitationResponse } from '@lobechat/mcp-elicitation/form';
import {
  MCP_CONTINUATION_CONTROL,
  type McpElicitationRequest,
  type McpElicitationResponse,
} from '@lobechat/mcp-elicitation/types';
import type { ExecuteToolRequest } from '@lobechat/proto/agent-runtime/host';
import { isRecord } from '@lobechat/utils/object';

import { ConnectorModel } from '@/database/models/connector';
import { PluginModel } from '@/database/models/plugin';
import type { LobeChatDatabase } from '@/database/type';
import { mcpConnectionBinding } from '@/server/services/mcp/elicitation/binding';
import { McpElicitationService } from '@/server/services/mcp/elicitation/McpElicitationService';
import { resolveMcpInvocationManifest } from '@/server/services/mcp/elicitation/resume';
import type { HostKey, HostStore } from '@/server/services/redis/agentRuntimeHost';
import type { McpQuestion } from '@/server/services/toolExecution/types';

import type { HostOperation } from './operation';

export type McpAnswers = Record<string, McpElicitationResponse>;

/** `Deferred.request_json` of a question an MCP server asks. */
export interface McpInputRequest {
  apiName: string;
  /** The call is given up when no answer came by then. */
  deadlineMs: number;
  identifier: string;
  kind: 'mcp_elicitation';
  /** Empty when the server only waits for the user to go on or cancel. */
  requests: Record<string, McpElicitationRequest>;
  serverName: string;
}

export async function describeQuestion(
  db: LobeChatDatabase,
  { agentId, userId, workspaceId }: HostOperation,
  { apiName, identifier }: Pick<ExecuteToolRequest, 'apiName' | 'identifier'>,
  question: Pick<McpQuestion, 'deadline' | 'requests'>,
): Promise<McpInputRequest> {
  const workspace = workspaceId ?? undefined;
  const [connector] = await new ConnectorModel(db, userId, workspace).resolveByIdentifiers(
    [identifier],
    agentId ?? undefined,
  );
  const plugin = connector
    ? undefined
    : await new PluginModel(db, userId, workspace).findById(identifier);
  return {
    apiName,
    deadlineMs: question.deadline,
    identifier,
    kind: 'mcp_elicitation',
    requests: question.requests,
    serverName: connector?.name ?? plugin?.manifest?.meta.title ?? identifier,
  };
}

const questionKey = (dispatchId: string): HostKey => `tool:question:${dispatchId}`;

/** A saved turn only knows that a call asks something, so the question is kept for its form. */
export async function keepQuestion(store: HostStore, dispatchId: string, request: McpInputRequest) {
  const question = { ...request, id: randomUUID() };
  await store.set(
    questionKey(dispatchId),
    JSON.stringify(question),
    request.deadlineMs - Date.now(),
  );
}

/** The question a call asks now. Its ID differs from the one before it. */
export async function keptQuestion(store: HostStore, dispatchId: string) {
  const kept = await store.get(questionKey(dispatchId));
  return kept === null ? undefined : (JSON.parse(kept) as McpInputRequest & { id: string });
}

/**
 * Checks an answer against its question with the previous engine's rules. The
 * user's route calls it as well, to refuse a bad answer before it is sent on.
 */
export function readAnswers(requests: McpInputRequest['requests'], json: string): McpAnswers {
  const answers: unknown = JSON.parse(json);
  const keys = Object.keys(requests);
  const expected = keys.length ? keys.sort() : [MCP_CONTINUATION_CONTROL];
  if (!isRecord(answers) || Object.keys(answers).sort().join('\n') !== expected.join('\n'))
    throw new Error('MCP elicitation response identity mismatch');
  const responses = answers as McpAnswers;
  if (!keys.length) {
    const control = responses[MCP_CONTINUATION_CONTROL];
    if (!['accept', 'decline', 'cancel'].includes(control?.action) || control.content !== undefined)
      throw new Error('Invalid MCP continuation control');
  }
  for (const [key, request] of Object.entries(requests)) {
    const errors = validateMcpElicitationResponse(request, responses[key]);
    if (errors.length) throw new Error(errors.join('\n'));
  }
  return responses;
}

/** Everything the call needs to be made again with the answer. */
export async function answerMcpCall(
  db: LobeChatDatabase,
  operation: HostOperation,
  request: Pick<ExecuteToolRequest, 'answerJson' | 'apiName' | 'argumentsJson' | 'identifier'>,
  question: McpQuestion,
): Promise<{ continuation: McpElicitationContinuation; manifest: LobeToolManifest }> {
  const answers = readAnswers(question.requests, request.answerJson);
  // Credentials and permissions are read again. The user may have changed them.
  const manifest = await resolveMcpInvocationManifest(
    new McpElicitationService(db, operation.userId, operation.workspaceId ?? undefined),
    request.identifier,
    request.apiName,
    {
      agentId: operation.agentId ?? undefined,
      args: request.argumentsJson,
      topicId: operation.topicId ?? undefined,
    },
  );
  if (
    mcpConnectionBinding(manifest.mcpParams, manifest.mcpConnectorAccount) !==
    question.connectionBinding
  )
    throw new Error('MCP connection changed while awaiting user input');
  const refused = Object.values(answers).some(({ action }) => action !== 'accept');
  if (refused && question.checkpoint.legacyUrl)
    throw new Error('The user cancelled the external MCP interaction.');
  if (refused && !Object.keys(question.requests).length)
    throw new Error('The user cancelled the pending MCP operation.');

  return {
    continuation: {
      ...question.checkpoint,
      inputResponses: Object.keys(question.requests).length ? answers : {},
    },
    manifest,
  };
}

export const unanswered = {
  content: 'MCP user interaction timed out. The original tool operation was not repeated.',
  error: {
    code: 'MCP_ELICITATION_TIMEOUT',
    kind: 'stop',
    message: 'MCP user interaction timed out',
  },
  executionTime: 0,
  success: false,
};

export const answerFailed = (error: unknown) => {
  const message = error instanceof Error ? error.message : 'MCP continuation failed';
  return {
    content: message,
    error: { code: 'MCP_ELICITATION_FAILED', kind: 'stop', message },
    executionTime: 0,
    success: false,
  };
};
