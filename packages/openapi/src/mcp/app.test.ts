// @vitest-environment node
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { eq } from 'drizzle-orm';
import OpenAI from 'openai';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `/mcp` driven by the official MCP SDK client over a real HTTP port: the real app with its auth and
 * workspace middlewares, the real tool registry, the openapi services it calls and the real agent
 * runtime, on a PGlite database. API keys are real `api_keys` rows, so scope filtering and workspace
 * binding run exactly as in production. Only the database handle, object storage, the LLM and the
 * verification of OAuth tokens are stand-ins. `MCP_TEST_LOG=1` prints every JSON-RPC exchange.
 */
Object.assign(process.env, { NODE_ENV: process.env.NODE_ENV ?? 'test' });
process.env.KEY_VAULTS_SECRET ??= Buffer.alloc(32, 7).toString('base64');
process.env.OPENAI_API_KEY = 'sk-test-fake-api-key-for-testing';

const holder = vi.hoisted(() => ({
  /** Whether the deployment adds a tool of its own, or the error it fails with instead. */
  extended: false as Error | boolean,
  /** What an OAuth token says, by token. */
  jwts: {} as Record<string, Record<string, unknown>>,
  objects: new Map<string, Uint8Array>(),
  serverDB: undefined as unknown,
}));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => holder.serverDB,
}));

vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ENABLE_BUSINESS_FEATURES: true,
}));
vi.mock('@/envs/auth', async (importOriginal) => {
  const { authEnv } = await importOriginal<{ authEnv: object }>();
  return { authEnv: { ...authEnv, ENABLE_OIDC: true } };
});
vi.mock('@/libs/oidc-provider/jwt', () => ({
  validateOIDCJWT: async (token: string) => {
    const tokenData = holder.jwts[token];
    if (!tokenData) throw new Error('invalid token');
    return { clientId: tokenData.client_id, tokenData, userId: tokenData.sub };
  },
}));
/** A deployment with an inbox: for inbox keys, and for whoever acts as the user. */
vi.mock('@/business/server/mcp', async () => {
  const { z } = await import('zod');
  return {
    businessMcpEndpoint: () => undefined,
    businessMcpExtension: (_c: unknown, access: { asUser: boolean; inboxAgentId?: string }) =>
      holder.extended && (access.asUser || access.inboxAgentId)
        ? {
            capabilities: { extensions: { 'test/inbox': {} } },
            instructions: 'The inbox of hosted agents.',
            register: (server: any) => {
              if (holder.extended instanceof Error) throw holder.extended;
              server.registerTool('inbox_whoami', { inputSchema: z.object({}) }, async () => ({
                content: [{ text: JSON.stringify(access), type: 'text' }],
              }));
            },
          }
        : undefined,
  };
});

/** Workspaces are a business feature: the open-source build lists none. */
vi.mock('../services/workspace.service', () => ({
  WorkspaceRestService: class {
    listWorkspaces = async () => [{ id: 'e1-mcp-ws', name: 'E1 MCP', plan: 'pro', role: 'owner' }];
  },
}));

/** In-memory object storage in place of S3. */
vi.mock('@/server/modules/S3', () => ({
  FileS3: class {
    createPreSignedUrlForPreview = async (key: string) => `https://s3.test/${key}?signed`;
    deleteFile = async (key: string) => void holder.objects.delete(key);
    getFileByteArray = async (key: string) => holder.objects.get(key) ?? new Uint8Array();
    getFileContent = async (key: string) => new TextDecoder().decode(holder.objects.get(key));
    uploadBuffer = async (key: string, buffer: Buffer) =>
      void holder.objects.set(key, new Uint8Array(buffer));
  },
}));
vi.mock('@/server/services/file', () => ({
  FileService: class {
    getFullFileUrl = async (path: string) => (path ? `https://s3.test/${path}` : '');
  },
}));
vi.mock('@/server/services/document', () => ({
  DocumentService: class {
    parseFile = async (fileId: string) => {
      const { files } = await import('@/database/schemas');
      const { eq } = await import('drizzle-orm');
      const [file] = await (holder.serverDB as any)
        .select()
        .from(files)
        .where(eq(files.id, fileId));
      const content = new TextDecoder().decode(holder.objects.get(file.url));
      return { content, pages: [], title: file.name, totalCharCount: content.length };
    };
  },
}));

const { getTestDB } = await import('@/database/core/getTestDB');
const {
  agentOperations,
  agents,
  apiKeys,
  files,
  knowledgeBases,
  messages,
  topics,
  users,
  workspaceMembers,
  workspaces,
} = await import('@/database/schemas');
const { hashApiKey } = await import('@lobechat/utils/server');
const { defaultMcpEndpoint } = await import('@/libs/oidc-provider/mcpEndpoint');
const { mcpApp } = await import('./app');

const serverDB = await getTestDB();
holder.serverDB = serverDB;

const OWNER = 'e1-mcp-owner';
const STRANGER = 'e1-mcp-stranger';
const WORKSPACE = 'e1-mcp-ws';
const FINAL_ANSWER = 'The release notes are ready.';
let MCP_URL: string;
/** What a client of the protocol version 2026-07-28 says about itself in every request. */
const META = {
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
};

/** Serve the app on a real port, the way the server hands it requests. */
const httpServer = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers))
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  const response = await mcpApp.fetch(
    new Request(`http://${req.headers.host}${req.url}`, {
      body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
      headers,
      method: req.method,
    }),
  );
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
});

beforeAll(async () => {
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  MCP_URL = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`;
});
afterAll(() => new Promise<void>((resolve) => httpServer.close(() => resolve())));

/** `fetch`, printing each JSON-RPC request and response when `MCP_TEST_LOG=1`. */
const loggingFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  if (process.env.MCP_TEST_LOG !== '1') return response;
  const auth = new Headers(init?.headers).get('authorization')?.slice(0, 18);
  const body = await response.clone().text();
  console.info(
    `--> ${init?.method ?? 'GET'} ${String(input)} (Authorization: ${auth}…)\n${String(init?.body ?? '')}\n<-- ${response.status}\n${body}\n`,
  );
  return response;
};

/** `sk-lh-` + 16 lowercase alphanumerics — the format the auth middleware checks. */
const KEYS = {
  chatOnly: 'sk-lh-e1mcpchatonly001',
  full: 'sk-lh-e1mcpfullaccess1',
  inbox: 'sk-lh-e1mcpagentinbox1',
  noModel: 'sk-lh-e1mcpnomodelinv1',
  stranger: 'sk-lh-e1mcpstranger001',
  workspace: 'sk-lh-e1mcpworkspace01',
} as const;

const ALL_TOOLS = [
  'get_agent',
  'get_run',
  'get_topic',
  'list_agents',
  'list_files',
  'list_knowledge_bases',
  'read_file',
  'run_agent',
  'search_messages',
  'search_topics',
  'upload_file',
];

const CHAT_TOOLS = ['get_topic', 'search_messages', 'search_topics'];

const clients: Client[] = [];

/** An MCP SDK client speaking Streamable HTTP to the served app. */
const connect = async (key: string, headers: Record<string, string> = {}) => {
  const client = new Client({ name: 'e1-test-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    fetch: loggingFetch,
    requestInit: { headers: { authorization: `Bearer ${key}`, ...headers } },
  });
  await client.connect(transport);
  clients.push(client);
  return client;
};

const callJson = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
  const result = await client.callTool({ arguments: args, name });
  return { ...result, data: result.structuredContent as any };
};

const errorText = (result: { content?: unknown }) =>
  (result.content as { text: string }[])[0]?.text ?? '';

let agentId: string;
let strangerAgentId: string;
let workspaceAgentId: string;
let topicId: string;
let strangerTopicId: string;

beforeEach(async () => {
  holder.objects.clear();
  holder.extended = false;
  holder.jwts = {
    mcp: { aud: defaultMcpEndpoint().url, client_id: 'lca_app', scope: '', sub: OWNER },
    scoped: { aud: 'urn:lobehub:chat', client_id: 'lca_app', scope: 'chat:read', sub: OWNER },
  };
  for (const table of [
    files,
    messages,
    topics,
    agents,
    knowledgeBases,
    apiKeys,
    workspaceMembers,
    workspaces,
    users,
  ])
    await serverDB.delete(table);

  await serverDB.insert(users).values([{ id: OWNER }, { id: STRANGER }]);
  await serverDB
    .insert(workspaces)
    .values({ id: WORKSPACE, name: 'E1 MCP', primaryOwnerId: OWNER, slug: 'e1-mcp' });
  await serverDB
    .insert(workspaceMembers)
    .values({ role: 'owner', userId: OWNER, workspaceId: WORKSPACE });

  const key = (value: string, userId: string, scopes: string[], workspaceId?: string) => ({
    key: value,
    keyHash: hashApiKey(value),
    name: value,
    scopes,
    userId,
    workspaceId: workspaceId ?? null,
  });
  await serverDB
    .insert(apiKeys)
    .values([
      key(KEYS.full, OWNER, ['*']),
      key(KEYS.chatOnly, OWNER, ['chat:read']),
      key(KEYS.inbox, OWNER, ['agent-inbox:agt_hosted']),
      key(KEYS.noModel, OWNER, ['agent:read', 'run:write']),
      key(KEYS.stranger, STRANGER, ['*']),
      key(KEYS.workspace, OWNER, ['*'], WORKSPACE),
    ]);

  const agentRow = (title: string, userId: string, workspaceId?: string) => ({
    model: 'gpt-5-pro',
    plugins: [],
    provider: 'openai',
    systemRole: 'You write release notes.',
    title,
    userId,
    workspaceId: workspaceId ?? null,
  });
  [{ id: agentId }, { id: strangerAgentId }, { id: workspaceAgentId }] = await serverDB
    .insert(agents)
    .values([
      agentRow('Release Writer', OWNER),
      agentRow('Stranger Agent', STRANGER),
      agentRow('Workspace Helper', OWNER, WORKSPACE),
    ])
    .returning({ id: agents.id });

  [{ id: topicId }, { id: strangerTopicId }] = await serverDB
    .insert(topics)
    .values([
      { title: 'Quarterly roadmap', userId: OWNER },
      { title: 'Stranger roadmap', userId: STRANGER },
    ])
    .returning({ id: topics.id });
  await serverDB.insert(messages).values([
    {
      content: 'Plan the roadmap for Q3',
      createdAt: new Date('2026-01-01T00:00:00Z'),
      role: 'user',
      topicId,
      userId: OWNER,
    },
    {
      content: 'Q3 focuses on the MCP server',
      createdAt: new Date('2026-01-01T00:01:00Z'),
      role: 'assistant',
      topicId,
      userId: OWNER,
    },
    {
      content: 'Stranger roadmap secret',
      role: 'user',
      topicId: strangerTopicId,
      userId: STRANGER,
    },
  ]);
  await serverDB.insert(knowledgeBases).values({ name: 'Product docs', userId: OWNER });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

describe('/mcp transport and auth', () => {
  it('refuses a request without credentials', async () => {
    const res = await fetch(MCP_URL, {
      body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'tools/list' }),
      headers: {
        'accept': 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      method: 'POST',
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(
      `Bearer realm="LobeHub MCP", resource_metadata="${defaultMcpEndpoint().metadataUrl}"`,
    );
  });

  it('refuses an unknown API key', async () => {
    await expect(connect('sk-lh-e1mcpunknownkey1')).rejects.toThrow();
  });

  it('answers GET with 405: the endpoint is stateless', async () => {
    const res = await fetch(MCP_URL, {
      headers: { authorization: `Bearer ${KEYS.full}` },
      method: 'GET',
    });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
  });

  it('initializes and lists every tool for a full-access key', async () => {
    const client = await connect(KEYS.full);
    expect(client.getServerVersion()).toMatchObject({ name: 'lobehub' });
    expect(client.getInstructions()).toContain('run_agent');
    expect(client.getServerCapabilities()).toMatchObject({ prompts: {}, resources: {}, tools: {} });
    expect(client.getNegotiatedProtocolVersion()).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(ALL_TOOLS);
    const runAgent = tools.find((tool) => tool.name === 'run_agent')!;
    expect(runAgent.inputSchema).toMatchObject({
      properties: { agentId: { type: 'string' }, input: { type: 'string' } },
      required: expect.arrayContaining(['agentId', 'input']),
    });
    expect(tools.find((tool) => tool.name === 'list_agents')!.annotations?.readOnlyHint).toBe(true);
  });

  it("filters tools, resources and prompts by the key's scopes", async () => {
    const client = await connect(KEYS.chatOnly);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(CHAT_TOOLS);

    // A tool outside the key's scopes is not there to call.
    await expect(client.callTool({ arguments: {}, name: 'list_agents' })).rejects.toThrow(
      /Tool list_agents not found/,
    );

    const { resourceTemplates } = await client.listResourceTemplates();
    expect(resourceTemplates.map((template) => template.uriTemplate)).toEqual([
      'lobehub://topics/{topicId}',
    ]);
    await expect(client.readResource({ uri: 'lobehub://agents' })).rejects.toThrow();
  });

  it('needs model:invoke on top of run:write to run an agent', async () => {
    const client = await connect(KEYS.noModel);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain('list_agents');
    expect(names).not.toContain('run_agent');
    expect(names).toContain('get_run'); // run:write implies run:read
  });

  it('refuses a personal key that asks for a workspace', async () => {
    await expect(connect(KEYS.full, { 'x-workspace-id': WORKSPACE })).rejects.toThrow(
      /workspace_mismatch/,
    );
  });
});

describe('/mcp failures', () => {
  const post = (contentType: string) =>
    fetch(MCP_URL, {
      body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'tools/list' }),
      headers: {
        'accept': 'application/json, text/event-stream',
        'authorization': `Bearer ${KEYS.full}`,
        'content-type': contentType,
      },
      method: 'POST',
    });

  it('logs why a server could not be built', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const cause = new Error('the inbox is broken');
    holder.extended = cause;
    expect((await post('application/json')).status).toBe(500);
    expect(logged.mock.calls).toEqual([['MCP request failed:', cause]]);
  });

  it('logs no error for a mistake of the client', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await post('text/plain')).status).toBe(415);
    expect(logged).not.toHaveBeenCalled();
  });
});

describe('/mcp credentials', () => {
  const toolNames = async (credential: string) =>
    (await (await connect(credential)).listTools()).tools.map(({ name }) => name).sort();

  it('keeps an agent inbox key away from the data of its user', async () => {
    holder.extended = true;
    const client = await connect(KEYS.inbox);
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(['inbox_whoami']);
    expect(client.getServerCapabilities()).not.toHaveProperty('resources');
    expect(client.getServerCapabilities()).not.toHaveProperty('prompts');
    expect(client.getInstructions()).toBe('The inbox of hosted agents.');
    await expect(client.callTool({ arguments: {}, name: 'list_agents' })).rejects.toThrow(
      /Tool list_agents not found/,
    );
    expect(errorText(await callJson(client, 'inbox_whoami'))).toBe(
      JSON.stringify({ asUser: false, inboxAgentId: 'agt_hosted' }),
    );
  });

  it('refuses an agent inbox key where there is no inbox', async () => {
    await expect(connect(KEYS.inbox)).rejects.toThrow(/forbidden/);
  });

  it('gives the inbox to who acts as the user, not to restricted credentials', async () => {
    holder.extended = true;
    expect(await toolNames(KEYS.full)).toEqual([...ALL_TOOLS, 'inbox_whoami'].sort());
    expect(await toolNames(KEYS.chatOnly)).toEqual(CHAT_TOOLS);
    expect(await toolNames('scoped')).toEqual(CHAT_TOOLS);
  });

  it('gives a token for this endpoint everything, whatever scopes its client asked for', async () => {
    holder.extended = true;
    expect(await toolNames('mcp')).toEqual(
      [...ALL_TOOLS, 'inbox_whoami', 'list_workspaces'].sort(),
    );
  });

  it('lets a signed-in user choose the workspace of a call, and only one of theirs', async () => {
    const client = await connect('mcp');
    expect(client.getInstructions()).toContain('personal space unless you pass a `workspaceId`');
    const { data } = await callJson(client, 'list_workspaces');
    expect(data.workspaces).toEqual([{ id: WORKSPACE, name: 'E1 MCP', role: 'owner' }]);

    const ids = async (args = {}) =>
      (await callJson(client, 'list_agents', args)).data.agents.map(({ id }: any) => id);
    expect(await ids()).toEqual([agentId]);
    expect(await ids({ workspaceId: WORKSPACE })).toEqual([workspaceAgentId]);

    await serverDB.delete(workspaceMembers);
    const refused = await callJson(client, 'list_agents', { workspaceId: WORKSPACE });
    expect(refused.isError).toBe(true);
    expect(errorText(refused)).toMatch(/^403: Not a member/);
  });

  it('names list_workspaces only to who can call it', async () => {
    const seen = async (credential: string) => {
      const client = await connect(credential);
      const { tools } = await client.listTools();
      const { workspaceId } = tools.find(({ name }) => name === 'search_topics')!.inputSchema
        .properties as Record<string, { description: string }>;
      return `${client.getInstructions()} ${workspaceId.description}`;
    };
    expect((await seen('mcp')).match(/list_workspaces/g)).toHaveLength(2);
    expect(await seen('scoped')).not.toContain('list_workspaces');
    expect(await seen('scoped')).toContain('unless you pass a `workspaceId`');
  });

  it('offers no choice when the credential or the header has decided', async () => {
    for (const client of [
      await connect(KEYS.full),
      await connect('mcp', { 'x-workspace-id': WORKSPACE }),
    ]) {
      const { tools } = await client.listTools();
      expect(tools.map(({ name }) => name).sort()).toEqual(ALL_TOOLS);
      for (const { inputSchema } of tools)
        expect(inputSchema.properties ?? {}).not.toHaveProperty('workspaceId');
    }
    // An argument that a tool does not have must not get a key out of its own space.
    const { data } = await callJson(await connect(KEYS.full), 'list_agents', {
      workspaceId: WORKSPACE,
    });
    expect(data.agents.map(({ id }: any) => id)).toEqual([agentId]);
  });
});

describe('/mcp tools', () => {
  it('lists only the caller’s own agents, scoped to the workspace the key belongs to', async () => {
    const personal = await callJson(await connect(KEYS.full), 'list_agents');
    expect(personal.isError).toBeFalsy();
    expect(personal.data.agents.map((agent: any) => agent.id)).toEqual([agentId]);

    const workspace = await callJson(await connect(KEYS.workspace), 'list_agents');
    expect(workspace.data.agents.map((agent: any) => agent.id)).toEqual([workspaceAgentId]);

    const filtered = await callJson(await connect(KEYS.full), 'list_agents', {
      keyword: 'nothing',
    });
    expect(filtered.data.agents).toEqual([]);
  });

  it('finds and reads an agent by the name the product shows, even with a blank title', async () => {
    await serverDB.update(agents).set({ name: 'Alice', title: '' }).where(eq(agents.id, agentId));
    const client = await connect(KEYS.full);

    const found = await callJson(client, 'list_agents', { keyword: 'alice' });
    expect(found.data.agents).toEqual([
      expect.objectContaining({ id: agentId, name: 'Alice', title: '' }),
    ]);
    const agent = await callJson(client, 'get_agent', { agentId });
    expect(agent.data).toMatchObject({ id: agentId, name: 'Alice', title: '' });

    const { resources } = await client.listResources();
    expect(resources.find(({ uri }) => uri === `lobehub://agents/${agentId}`)?.name).toBe('Alice');
  });

  it("does not read another user's agent", async () => {
    const client = await connect(KEYS.full);
    expect((await callJson(client, 'get_agent', { agentId })).data).toMatchObject({
      id: agentId,
      systemRole: 'You write release notes.',
    });
    const refused = await callJson(client, 'get_agent', { agentId: strangerAgentId });
    expect(refused.isError).toBe(true);
    expect(errorText(refused)).toMatch(/^40[34]/);
  });

  it('searches topics and messages, and reads a topic, without leaking other users’', async () => {
    const client = await connect(KEYS.chatOnly);

    const found = await callJson(client, 'search_topics', { keyword: 'roadmap' });
    expect(found.data.topics.map((topic: any) => topic.id)).toEqual([topicId]);

    const hits = await callJson(client, 'search_messages', { keyword: 'roadmap' });
    expect(hits.data.messages.map((message: any) => message.content)).toEqual([
      'Plan the roadmap for Q3',
    ]);

    const topic = await callJson(client, 'get_topic', { topicId });
    expect(topic.data.topic).toMatchObject({ id: topicId, title: 'Quarterly roadmap' });
    expect(topic.data.messages.map((message: any) => message.role)).toEqual(['user', 'assistant']);
    expect(topic.data.messageTotal).toBe(2);

    // A long conversation is read from its tail, still oldest first.
    const tail = await callJson(client, 'get_topic', { messageLimit: 1, topicId });
    expect(tail.data.messages.map((message: any) => message.content)).toEqual([
      'Q3 focuses on the MCP server',
    ]);

    const refused = await callJson(client, 'get_topic', { topicId: strangerTopicId });
    expect(refused.isError).toBe(true);
    expect(errorText(refused)).toMatch(/^40[34]/);
  });

  // Regression: the search matched on ownership alone, which both kinds of topic pass.
  it('leaves share visitor and Channel run messages out of the search', async () => {
    await serverDB.insert(topics).values([
      { id: 'tpc_visitor', senderId: 'visitor', userId: OWNER },
      { id: 'tpc_channel', trigger: 'channel', userId: OWNER },
    ]);
    const message = (content: string, topic: string | null, minute: number) => ({
      content,
      createdAt: new Date(Date.UTC(2026, 0, 2, 0, minute)),
      role: 'user' as const,
      topicId: topic,
      userId: OWNER,
    });
    await serverDB
      .insert(messages)
      .values([
        message('Roadmap note without a topic', null, 0),
        message('Roadmap question from a visitor', 'tpc_visitor', 1),
        message('Roadmap request from a Channel', 'tpc_channel', 2),
      ]);
    const client = await connect(KEYS.chatOnly);
    const search = async (limit?: number) => {
      const hits = await callJson(client, 'search_messages', { keyword: 'roadmap', limit });
      return hits.data.messages.map((hit: any) => hit.content);
    };

    expect(await search()).toEqual(['Roadmap note without a topic', 'Plan the roadmap for Q3']);
    // The newer hidden messages must not use up the limit.
    expect(await search(1)).toEqual(['Roadmap note without a topic']);
  });

  it('narrows topics to an agent and to a status, and says which are pinned', async () => {
    const topic = (id: string, values: Partial<typeof topics.$inferInsert> = {}) => ({
      agentId,
      id,
      title: id,
      userId: OWNER,
      ...values,
    });
    await serverDB.insert(topics).values([
      topic('tpc_running', { favorite: true, status: 'running' }),
      // A run the server started: the persisted status stays `active`.
      topic('tpc_server_run', {
        metadata: { runningOperation: { assistantMessageId: 'msg', operationId: 'op_live' } },
        status: 'active',
      }),
      topic('tpc_waiting', { status: 'waitingForHuman' }),
      topic('tpc_no_status'),
    ]);
    await serverDB.insert(agentOperations).values({
      id: 'op_live',
      startedAt: new Date(),
      status: 'running',
      topicId: 'tpc_server_run',
      userId: OWNER,
    });
    const client = await connect(KEYS.chatOnly);
    const search = async (args: Record<string, unknown>) => {
      const { data } = await callJson(client, 'search_topics', { agentId, ...args });
      return { ids: data.topics.map(({ id }: any) => id).sort(), ...data };
    };

    const all = await search({});
    expect(all.total).toBe(4);
    expect(all.topics[0]).toMatchObject({ favorite: true, id: 'tpc_running', status: 'running' });
    expect(Object.fromEntries(all.topics.map(({ id, status }: any) => [id, status]))).toEqual({
      tpc_no_status: 'active',
      tpc_running: 'running',
      tpc_server_run: 'running',
      tpc_waiting: 'waitingForHuman',
    });

    const running = await search({ statuses: ['running'] });
    expect(running).toMatchObject({ ids: ['tpc_running', 'tpc_server_run'], total: 2 });
    const idle = await search({ statuses: ['active'] });
    expect(idle).toMatchObject({ ids: ['tpc_no_status'], total: 1 });
    const several = await search({ statuses: ['running', 'waitingForHuman'] });
    expect(several.total).toBe(3);

    const read = await callJson(client, 'get_topic', { topicId: 'tpc_server_run' });
    expect(read.data.topic).toMatchObject({ favorite: false, status: 'running' });

    // Archived topics (`completed` in the app's data) stay out until asked for, pinned or not.
    await serverDB
      .insert(topics)
      .values([
        topic('tpc_completed', { favorite: true, status: 'completed' }),
        topic('tpc_archived', { status: 'archived' }),
      ]);
    expect(await search({})).toMatchObject({ ids: all.ids, total: 4 });
    expect(await search({ statuses: ['completed', 'archived'] })).toMatchObject({
      ids: ['tpc_archived', 'tpc_completed'],
      total: 2,
    });

    const unknown = await client.callTool({
      arguments: { statuses: ['paused'] },
      name: 'search_topics',
    });
    expect(unknown.isError).toBe(true);
  });

  it('rejects invalid arguments', async () => {
    const client = await connect(KEYS.chatOnly);
    const invalid = await client.callTool({ arguments: { keyword: '' }, name: 'search_messages' });
    expect(invalid.isError).toBe(true);
    expect(errorText(invalid)).toMatch(/keyword/i);
  });

  it('uploads a text file, then lists and reads it back', async () => {
    const client = await connect(KEYS.full);
    const uploaded = await callJson(client, 'upload_file', {
      name: 'notes.md',
      mimeType: 'text/markdown',
      text: '# Notes\nShip the MCP server.',
    });
    expect(uploaded.isError).toBeFalsy();
    const fileId = uploaded.data.file.id;
    expect(uploaded.data.file).toMatchObject({ name: 'notes.md' });

    const listed = await callJson(client, 'list_files', { keyword: 'notes' });
    expect(listed.data.files.map((file: any) => file.id)).toEqual([fileId]);

    const read = await callJson(client, 'read_file', { fileId, maxChars: 7 });
    expect(read.data).toMatchObject({ content: '# Notes', truncated: true });

    const stranger = await callJson(await connect(KEYS.stranger), 'read_file', { fileId });
    expect(stranger.isError).toBe(true);
  });

  it('refuses base64 that does not decode, and data without a mimeType', async () => {
    const client = await connect(KEYS.full);
    const corrupt = await callJson(client, 'upload_file', {
      data: 'not*base64!',
      mimeType: 'application/pdf',
      name: 'a.pdf',
    });
    expect(errorText(corrupt)).toBe('400: `data` is not valid base64');
    const untyped = await callJson(client, 'upload_file', { data: 'aGk=', name: 'a.bin' });
    expect(errorText(untyped)).toBe('400: `mimeType` is required with `data`');

    const binary = await callJson(client, 'upload_file', {
      data: Buffer.from('%PDF-1.7').toString('base64'),
      mimeType: 'application/pdf',
      name: 'spec.pdf',
    });
    expect(binary.isError).toBeFalsy();
    expect(binary.data.file).toMatchObject({ fileType: 'application/pdf', name: 'spec.pdf' });

    // Unpadded and URL-safe base64 decode too.
    const unpadded = await callJson(client, 'upload_file', {
      data: Buffer.from('hi?>').toString('base64url'),
      mimeType: 'text/plain',
      name: 'b.txt',
    });
    expect(unpadded.isError).toBeFalsy();
  });

  it('refuses an upload with both text and data', async () => {
    const client = await connect(KEYS.full);
    const refused = await callJson(client, 'upload_file', {
      data: 'aGk=',
      name: 'a.txt',
      text: 'hi',
    });
    expect(refused.isError).toBe(true);
    expect(errorText(refused)).toMatch(/^400/);
  });

  it('lists knowledge bases', async () => {
    const result = await callJson(await connect(KEYS.full), 'list_knowledge_bases');
    expect(result.data.knowledgeBases.map((kb: any) => kb.name)).toEqual(['Product docs']);
    const none = await callJson(await connect(KEYS.stranger), 'list_knowledge_bases');
    expect(none.data.knowledgeBases).toEqual([]);
  });
});

describe('/mcp run_agent', () => {
  const answerStream = () => {
    const chunks = [
      {
        response: {
          created_at: 0,
          id: 'resp_1',
          model: 'gpt-5-pro',
          object: 'response',
          output: [],
          status: 'in_progress',
        },
        type: 'response.created',
      },
      {
        content_index: 0,
        delta: FINAL_ANSWER,
        item_id: 'msg_1',
        output_index: 0,
        type: 'response.output_text.delta',
      },
      {
        response: {
          created_at: 0,
          id: 'resp_1',
          model: 'gpt-5-pro',
          object: 'response',
          output: [
            {
              content: [{ text: FINAL_ANSWER, type: 'output_text' }],
              id: 'msg_1',
              role: 'assistant',
              status: 'completed',
              type: 'message',
            },
          ],
          status: 'completed',
          usage: { input_tokens: 30, output_tokens: 8, total_tokens: 38 },
        },
        type: 'response.completed',
      },
    ];
    const iterator = () => ({
      [Symbol.asyncIterator]: async function* () {
        for (const chunk of chunks) yield chunk;
      },
      toReadableStream: () =>
        new ReadableStream({
          start(controller) {
            for (const chunk of chunks) controller.enqueue(chunk);
            controller.close();
          },
        }),
    });
    return Object.assign(iterator(), { tee: () => [iterator(), iterator()] });
  };

  beforeEach(() => {
    vi.spyOn(OpenAI.Responses.prototype, 'create').mockImplementation(
      () => Promise.resolve(answerStream() as any) as any,
    );
  });

  it('runs an agent through the runs service and returns its reply', async () => {
    const client = await connect(KEYS.full);
    const ran = await callJson(client, 'run_agent', {
      agentId,
      input: 'Write the release notes',
      waitSeconds: 30,
    });
    expect(ran.isError).toBeFalsy();
    expect(ran.data).toMatchObject({
      result: { content: FINAL_ANSWER },
      status: 'completed',
    });
    expect(ran.data.id).toBeTruthy();

    // The run is a normal run: readable through get_run, its conversation through get_topic.
    const run = await callJson(client, 'get_run', { runId: ran.data.id });
    expect(run.data).toMatchObject({ id: ran.data.id, status: 'completed' });
    const topic = await callJson(client, 'get_topic', { topicId: ran.data.topicId });
    expect(topic.data.messages.map((message: any) => message.content)).toContain(
      'Write the release notes',
    );
  }, 60_000);

  it('returns the run id at once with waitSeconds 0', async () => {
    const client = await connect(KEYS.full);
    const ran = await callJson(client, 'run_agent', { agentId, input: 'Go', waitSeconds: 0 });
    expect(ran.isError).toBeFalsy();
    expect(ran.data.id).toBeTruthy();
    expect(['queued', 'running', 'completed']).toContain(ran.data.status);
  });

  it('stops waiting once the caller has gone', async () => {
    // A run that never finishes on its own: the model call hangs.
    vi.spyOn(OpenAI.Responses.prototype, 'create').mockImplementation(
      () => new Promise(() => {}) as any,
    );
    const { MCP_TOOLS } = await import('./tools');
    const runAgent = MCP_TOOLS.find((tool) => tool.name === 'run_agent')!;
    const controller = new AbortController();
    let settled = false;
    const pending = runAgent
      .run(
        {
          apiKeyScopes: null,
          authType: 'apikey',
          choosesWorkspace: false,
          db: serverDB,
          signal: controller.signal,
          userId: OWNER,
        },
        { agentId, input: 'Hang', waitSeconds: 120 },
      )
      .then((result) => {
        settled = true;
        return result;
      });

    // The call keeps waiting while the caller is still connected …
    expect(settled).toBe(false);

    // … and returns the pending run — not a completed one — once the caller goes.
    controller.abort();
    const run = (await pending) as { id: string; status: string };
    expect(run.id).toBeTruthy();
    expect(['queued', 'running']).toContain(run.status);
  }, 20_000);

  it.each([
    { headers: {}, meta: undefined, name: 'a client of the versions before' },
    {
      headers: {
        'mcp-method': 'tools/call',
        'mcp-name': 'run_agent',
        'mcp-protocol-version': '2026-07-28',
      },
      meta: META,
      name: 'a client of 2026-07-28',
    },
  ] as { headers: Record<string, string>; meta?: object; name: string }[])(
    'answers $name with a stream while a run goes on',
    async ({ headers, meta }) => {
      // The model never answers, and proxies give up on a response that stays silent.
      vi.spyOn(OpenAI.Responses.prototype, 'create').mockImplementation(
        () => new Promise(() => {}) as any,
      );
      vi.useFakeTimers({ toFake: ['setInterval'] });
      const closed = new AbortController();
      try {
        const response = await mcpApp.fetch(
          new Request(MCP_URL, {
            body: JSON.stringify({
              id: 1,
              jsonrpc: '2.0',
              method: 'tools/call',
              params: {
                _meta: meta,
                arguments: { agentId, input: 'Hang', waitSeconds: 120 },
                name: 'run_agent',
              },
            }),
            headers: {
              'accept': 'application/json, text/event-stream',
              'authorization': `Bearer ${KEYS.full}`,
              'content-type': 'application/json',
              ...headers,
            },
            method: 'POST',
            signal: closed.signal,
          }),
        );
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('text/event-stream');

        const first = response.body!.getReader().read();
        vi.advanceTimersByTime(15_000);
        expect(new TextDecoder().decode((await first).value)).toMatch(/^:/);
      } finally {
        closed.abort();
        vi.useRealTimers();
      }
    },
  );

  it("refuses to run another user's agent", async () => {
    const client = await connect(KEYS.full);
    const refused = await callJson(client, 'run_agent', {
      agentId: strangerAgentId,
      input: 'Hi',
      waitSeconds: 0,
    });
    expect(refused.isError).toBe(true);
    expect(errorText(refused)).toMatch(/^40[34]/);
  });
});

describe('/mcp tools of a deployment', () => {
  // They may wait, too, and proxies give up on a response that stays silent.
  it('are answered with a stream', async () => {
    holder.extended = true;
    const response = await mcpApp.fetch(
      new Request(MCP_URL, {
        body: JSON.stringify({
          id: 1,
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { _meta: META, arguments: {}, name: 'inbox_whoami' },
        }),
        headers: {
          'accept': 'application/json, text/event-stream',
          'authorization': `Bearer ${KEYS.full}`,
          'content-type': 'application/json',
          'mcp-method': 'tools/call',
          'mcp-name': 'inbox_whoami',
          'mcp-protocol-version': '2026-07-28',
        },
        method: 'POST',
      }),
    );
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(await response.text()).toContain('asUser');
  });
});

describe('/mcp resources and prompts', () => {
  // Nothing here ever tells of a change, so an open stream would only take up a place.
  it('ends a subscription to changes at once', async () => {
    const response = await mcpApp.fetch(
      new Request(MCP_URL, {
        body: JSON.stringify({
          id: 1,
          jsonrpc: '2.0',
          method: 'subscriptions/listen',
          params: {
            _meta: META,
            notifications: {
              promptsListChanged: true,
              resourcesListChanged: true,
              toolsListChanged: true,
            },
          },
        }),
        headers: {
          'accept': 'application/json, text/event-stream',
          'authorization': `Bearer ${KEYS.full}`,
          'content-type': 'application/json',
          'mcp-method': 'subscriptions/listen',
          'mcp-protocol-version': '2026-07-28',
        },
        method: 'POST',
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('"resultType":"complete"');
  });

  it('lists and reads agent and topic resources', async () => {
    const client = await connect(KEYS.full);
    const { resources } = await client.listResources();
    const uris = resources.map((resource) => resource.uri);
    expect(uris).toEqual(
      expect.arrayContaining([
        'lobehub://agents',
        `lobehub://agents/${agentId}`,
        `lobehub://topics/${topicId}`,
      ]),
    );
    expect(uris).not.toContain(`lobehub://topics/${strangerTopicId}`);

    const agentsResource = await client.readResource({ uri: 'lobehub://agents' });
    expect(JSON.parse((agentsResource.contents[0] as any).text).agents[0].id).toBe(agentId);

    const topic = await client.readResource({ uri: `lobehub://topics/${topicId}` });
    expect(JSON.parse((topic.contents[0] as any).text).messages).toHaveLength(2);

    await expect(
      client.readResource({ uri: `lobehub://topics/${strangerTopicId}` }),
    ).rejects.toThrow();
  });

  it('builds the summarize_topic prompt from the conversation', async () => {
    const client = await connect(KEYS.full);
    const { prompts } = await client.listPrompts();
    expect(prompts.map((prompt) => prompt.name)).toEqual(['summarize_topic']);
    const prompt = await client.getPrompt({ arguments: { topicId }, name: 'summarize_topic' });
    expect((prompt.messages[0].content as any).text).toContain('Q3 focuses on the MCP server');
  });
});
