import { AsyncLocalStorage } from 'node:async_hooks';

import type { CallToolResult, ReadResourceResult } from '@modelcontextprotocol/server';
import { createMcpHandler, McpServer, ResourceTemplate } from '@modelcontextprotocol/server';
import debug from 'debug';
import { z } from 'zod';

import type { BusinessMcpExtension } from '@/business/server/mcp';

import { requireWorkspaceMember } from '../middleware/workspace';
import type { McpCallContext } from './context';
import { allowsScopes, assertPermissions, describeToolError } from './context';
import {
  AGENT_READ,
  getAgent,
  LIST_WORKSPACES_TOOL,
  listAgents,
  MCP_TOOLS,
  MESSAGE_READ,
  readTopic,
  searchTopics,
  toolScopes,
  TOPIC_READ,
} from './tools';

const log = debug('lobe-hono:mcp');

export const LOBEHUB_MCP_SERVER_NAME = 'lobehub';

/** Reported to MCP clients as the server version in `initialize`. */
export const LOBEHUB_MCP_SERVER_VERSION = '1.0.0';

const INSTRUCTIONS = `LobeHub is a workspace of AI agents. Use these tools to find an agent (list_agents) and run it (run_agent), to look through past conversations (search_topics, search_messages, get_topic), and to work with files and knowledge bases. A run that is still going when run_agent returns can be polled with get_run.`;

/** Whether the caller gets `list_workspaces`. Nothing may point to a tool that is not there. */
const listsWorkspaces = (ctx: McpCallContext) =>
  ctx.choosesWorkspace && allowsScopes(ctx, toolScopes(LIST_WORKSPACES_TOOL));

const workspaceInstructions = (ctx: McpCallContext) =>
  `These tools work in your personal space unless you pass a \`workspaceId\`${listsWorkspaces(ctx) ? ' (list_workspaces lists them)' : ''}. An agent, conversation or file is only found in the workspace it belongs to, so keep passing the same \`workspaceId\`.`;

const workspaceIdField = (ctx: McpCallContext) =>
  z
    .string()
    .min(1)
    .optional()
    .describe(
      `The workspace to work in${listsWorkspaces(ctx) ? ' (see `list_workspaces`)' : ''}. Your personal space without it.`,
    );

const RESOURCE_LIST_LIMIT = 50;
const TOPIC_RESOURCE_MESSAGES = 100;

const json = (value: unknown) => JSON.stringify(value, null, 2);

const jsonResource = (uri: URL, value: unknown): ReadResourceResult => ({
  contents: [{ mimeType: 'application/json', text: json(value), uri: uri.href }],
});

/**
 * The tools, resources and prompts of the caller's own data. Every capability is decided up front
 * from the credential: an API key only sees what its scopes reach. Each call then re-checks the
 * caller's RBAC with the permission codes of the REST route the capability mirrors.
 */
const registerCapabilities = (server: McpServer, ctx: McpCallContext) => {
  const workspaceId = workspaceIdField(ctx);
  for (const tool of listsWorkspaces(ctx) ? [LIST_WORKSPACES_TOOL, ...MCP_TOOLS] : MCP_TOOLS) {
    if (!allowsScopes(ctx, toolScopes(tool))) continue;
    const takesWorkspace = ctx.choosesWorkspace && tool !== LIST_WORKSPACES_TOOL;

    server.registerTool(
      tool.name,
      {
        annotations: tool.annotations,
        description: tool.description,
        inputSchema: takesWorkspace ? tool.inputSchema.extend({ workspaceId }) : tool.inputSchema,
        title: tool.title,
      },
      async (args: unknown): Promise<CallToolResult> => {
        const { workspaceId = ctx.workspaceId, ...input } = args as { workspaceId?: string };
        try {
          if (workspaceId && workspaceId !== ctx.workspaceId)
            await requireWorkspaceMember(ctx.userId, workspaceId);
          const call = { ...ctx, workspaceId };
          await assertPermissions(call, tool.permissions);
          const result = await tool.run(call, input as never);
          return {
            content: [{ text: json(result), type: 'text' }],
            structuredContent: result as Record<string, unknown>,
          };
        } catch (error) {
          const { message, status } = describeToolError(error);
          const where = `tool ${tool.name} user ${ctx.userId} workspace ${workspaceId ?? '-'}`;
          // A refusal is the caller's to read; anything else is ours to look at.
          if (status >= 500) console.error(`MCP ${where} failed:`, error);
          else log('%s refused (%d): %s', where, status, message);
          return { content: [{ text: `${status}: ${message}`, type: 'text' }], isError: true };
        }
      },
    );
  }

  if (allowsScopes(ctx, ['agent:read'])) {
    server.registerResource(
      'agents',
      'lobehub://agents',
      {
        description: 'The agents you can run, newest first.',
        mimeType: 'application/json',
        title: 'Agents',
      },
      async (uri) => {
        await assertPermissions(ctx, [AGENT_READ]);
        return jsonResource(uri, await listAgents(ctx, { limit: RESOURCE_LIST_LIMIT }));
      },
    );

    server.registerResource(
      'agent',
      new ResourceTemplate('lobehub://agents/{agentId}', {
        list: async () => {
          await assertPermissions(ctx, [AGENT_READ]);
          const { agents } = await listAgents(ctx, { limit: RESOURCE_LIST_LIMIT });
          return {
            resources: agents.map((agent) => ({
              description: agent.description ?? undefined,
              mimeType: 'application/json',
              name: agent.title || agent.id,
              uri: `lobehub://agents/${agent.id}`,
            })),
          };
        },
      }),
      {
        description: "One agent's configuration.",
        mimeType: 'application/json',
        title: 'Agent',
      },
      async (uri, { agentId }) => {
        await assertPermissions(ctx, [AGENT_READ]);
        return jsonResource(uri, await getAgent(ctx, String(agentId)));
      },
    );
  }

  if (allowsScopes(ctx, ['chat:read'])) {
    server.registerResource(
      'topic',
      new ResourceTemplate('lobehub://topics/{topicId}', {
        list: async () => {
          await assertPermissions(ctx, [TOPIC_READ]);
          const { topics } = await searchTopics(ctx, { limit: RESOURCE_LIST_LIMIT });
          return {
            resources: topics.map((topic) => ({
              mimeType: 'application/json',
              name: topic.title || topic.id,
              uri: `lobehub://topics/${topic.id}`,
            })),
          };
        },
      }),
      {
        description: 'A conversation and its messages, oldest first.',
        mimeType: 'application/json',
        title: 'Topic',
      },
      async (uri, { topicId }) => {
        await assertPermissions(ctx, [TOPIC_READ, MESSAGE_READ]);
        return jsonResource(uri, await readTopic(ctx, String(topicId), TOPIC_RESOURCE_MESSAGES));
      },
    );

    server.registerPrompt(
      'summarize_topic',
      {
        argsSchema: z.object({
          topicId: z.string().min(1).describe('The conversation to summarize.'),
        }),
        description:
          'Summarize a LobeHub conversation: its decisions, open questions and next steps.',
        title: 'Summarize a conversation',
      },
      async ({ topicId }) => {
        await assertPermissions(ctx, [TOPIC_READ, MESSAGE_READ]);
        const topic = await readTopic(ctx, topicId, TOPIC_RESOURCE_MESSAGES);
        return {
          messages: [
            {
              content: {
                text: `Summarize this LobeHub conversation: the decisions made, the open questions, and the next steps.\n\n${json(topic)}`,
                type: 'text',
              },
              role: 'user',
            },
          ],
        };
      },
    );
  }
};

/** What one request is answered with. */
export interface McpServerParts {
  /** The caller, or `undefined` for one that must not reach the user's own data. */
  context?: McpCallContext;
  extension?: BusinessMcpExtension;
}

/**
 * Say that no news of changed lists will come. The library promises them by default, and then keeps
 * the streams of clients open that wait for them; their number is limited.
 */
const announceNoChanges = ({ server }: McpServer) => {
  const { prompts, resources, tools } = server.getCapabilities();
  server.registerCapabilities({
    ...(prompts && { prompts: { listChanged: false } }),
    ...(resources && { resources: { listChanged: false } }),
    ...(tools && { tools: { listChanged: false } }),
  });
};

/** Build the MCP server for one request; the endpoint is stateless. */
export const createLobeHubMcpServer = ({ context, extension }: McpServerParts): McpServer => {
  const instructions = [
    context && INSTRUCTIONS,
    context?.choosesWorkspace && workspaceInstructions(context),
    extension?.instructions,
  ].filter(Boolean);
  const server = new McpServer(
    { name: LOBEHUB_MCP_SERVER_NAME, title: 'LobeHub', version: LOBEHUB_MCP_SERVER_VERSION },
    { capabilities: extension?.capabilities, instructions: instructions.join('\n\n') },
  );
  if (context) registerCapabilities(server, context);
  extension?.register(server);
  announceNoChanges(server);
  return server;
};

/** What went wrong with the present request, by the handler's account. */
const failures = new AsyncLocalStorage<Error[]>();

const createHandler = (responseMode: 'json' | 'sse') =>
  createMcpHandler(
    ({ authInfo }) => createLobeHubMcpServer(authInfo?.extra?.parts as McpServerParts),
    {
      // Mistakes of a client end up here, too; `serveMcp` tells them apart by the answer.
      onerror: (error) => {
        log('request failed: %O', error);
        failures.getStore()?.push(error);
      },
      responseMode,
    },
  );

const jsonHandler = createHandler('json');
/** A stream sends something every 15 seconds, so no proxy gives up on a tool that takes long. */
const streamHandler = createHandler('sse');

const TOOL_NAMES: ReadonlySet<string> = new Set(MCP_TOOLS.map(({ name }) => name));

/**
 * Answer one request. Since the protocol version 2026-07-28 every tool call names its tool in a
 * header; for clients of the versions before, the handler streams every answer.
 */
export const serveMcp = async (request: Request, parts: McpServerParts): Promise<Response> => {
  const handler = TOOL_NAMES.has(request.headers.get('mcp-name') ?? '')
    ? streamHandler
    : jsonHandler;
  // The caller is authenticated already; `authInfo` only carries what was found out about them.
  const authInfo = { clientId: '', extra: { parts }, scopes: [], token: '' };
  const errors: Error[] = [];
  const response = await failures.run(errors, () => handler.fetch(request, { authInfo }));
  if (response.status >= 500) console.error('MCP request failed:', ...errors);
  return response;
};
