import { create } from '@bufbuild/protobuf';
import type { AgentState } from '@lobechat/agent-runtime';
import {
  type ExecuteToolEvent,
  type ExecuteToolRequest,
  ExecuteToolRequestSchema,
} from '@lobechat/proto/agent-runtime/host';
import {
  SignalResponseSchema,
  SignalStatus,
  type ToolResult,
} from '@lobechat/proto/agent-runtime/signal';
import { eq } from 'drizzle-orm';
import { beforeAll, vi } from 'vitest';

import { MessageModel } from '@/database/models/message';
import {
  agentOperations,
  agents,
  messagePlugins,
  messages,
  topics,
  users,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { GoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { hostStores, memoryStore } from '@/server/services/redis/agentRuntimeHost';

import type { ChildLauncher } from './children';
import type { ToolReplyMetadata } from './reply';
import { sealToolRun, type ToolRunFacts, toolRunFacts, type ToolStepFacts } from './runtime';
import type { HostServices, ToolHost } from './toolHost';

process.env.KEY_VAULTS_SECRET ??= Buffer.alloc(32, 7).toString('base64');

export const deployment = {
  AGENT_RUNTIME_DEPLOYMENT_ID: 'host-test',
  AGENT_RUNTIME_SERVICE_TOKEN: 'service-token-service-token-service',
  AGENT_RUNTIME_WORKER_URL: 'http://127.0.0.1:9',
} as GoAgentRuntimeDeployment;

export const ids = {
  agent: 'host-agent',
  assistant: 'host-assistant',
  tool: 'host-tool-message',
  toolCall: 'call_1',
  topic: 'host-topic',
  turn: 'op_host',
  user: 'host-user',
};
export const scope = { agentId: ids.agent, topicId: ids.topic, trigger: 'chat', userId: ids.user };

export const call = {
  apiName: 'createTodos',
  arguments: '{"items":["a"]}',
  id: ids.toolCall,
  identifier: 'lobe-agent',
  type: 'builtin' as const,
};

/** The rows Go wrote before it sends a call. `toolRow` is false for the previous engine. */
export async function seed(
  db: LobeChatDatabase,
  {
    operation = {},
    tool = call,
    toolRow = true,
  }: {
    operation?: Partial<typeof agentOperations.$inferInsert>;
    tool?: Record<string, unknown>;
    toolRow?: boolean;
  } = {},
) {
  await clean(db);
  await db.insert(users).values({ id: ids.user });
  await db.insert(agents).values({ id: ids.agent, userId: ids.user });
  await db.insert(topics).values({ agentId: ids.agent, id: ids.topic, userId: ids.user });
  await db.insert(agentOperations).values({
    agentId: ids.agent,
    id: ids.turn,
    status: 'running',
    topicId: ids.topic,
    trigger: 'chat',
    userId: ids.user,
    ...operation,
  });
  const model = new MessageModel(db, ids.user);
  await model.create(
    {
      agentId: ids.agent,
      content: '',
      metadata: { operationId: ids.turn } as never,
      role: 'assistant',
      tools: [tool as never],
      topicId: ids.topic,
    },
    ids.assistant,
  );
  if (toolRow) {
    await model.create(
      {
        agentId: ids.agent,
        content: '',
        parentId: ids.assistant,
        plugin: tool as never,
        role: 'tool',
        tool_call_id: tool.id as string,
        topicId: ids.topic,
      },
      ids.tool,
    );
    await db
      .update(messages)
      .set({ metadata: { turnAction: { dispatchId: 'dispatch' } } as never })
      .where(eq(messages.id, ids.tool));
  }
}

export async function clean(db: LobeChatDatabase) {
  await db.delete(agentOperations).where(eq(agentOperations.userId, ids.user));
  await db.delete(users).where(eq(users.id, ids.user));
}

/**
 * For a file whose cases seed the rows themselves. The first delete of a user in a new database
 * prepares what it deletes in every other table, which takes seconds on a busy machine. Without
 * this it counts as the time of the first case.
 */
export const cleanOnceBeforeCases = (db: LobeChatDatabase) => beforeAll(() => clean(db), 60_000);

export async function toolRow(db: LobeChatDatabase, id = ids.tool) {
  const [row] = await db
    .select({
      content: messages.content,
      error: messagePlugins.error,
      intervention: messagePlugins.intervention,
      metadata: messages.metadata,
      state: messagePlugins.state,
    })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(eq(messages.id, id));
  return row;
}

export const step: ToolStepFacts = { mode: 'single', model: 'model', provider: 'provider' };

export async function request(
  facts: ToolRunFacts = toolRunFacts({}),
  {
    step: stepFacts,
    ...values
  }: { step?: Partial<ToolStepFacts> } & Partial<
    Omit<ExecuteToolRequest, '$typeName' | 'scope'>
  > & {
      scope?: object;
    } = {},
  deploymentId = deployment.AGENT_RUNTIME_DEPLOYMENT_ID,
) {
  return create(ExecuteToolRequestSchema, {
    apiName: call.apiName,
    argumentsJson: call.arguments,
    assistantMessageId: ids.assistant,
    dispatchId: 'dispatch',
    identifier: call.identifier,
    runtimeJson: JSON.stringify({
      run: await sealToolRun(
        { ...deployment, AGENT_RUNTIME_DEPLOYMENT_ID: deploymentId },
        ids.turn,
        facts,
      ),
      step: { ...step, ...stepFacts },
    }),
    scope,
    source: call.type,
    stepIndex: 1,
    toolCallId: ids.toolCall,
    toolMessageId: ids.tool,
    turnId: ids.turn,
    ...values,
  });
}

export const noChildren: ChildLauncher = {
  cancelSubAgent: vi.fn(),
  startMember: vi.fn(),
  startSubAgent: vi.fn(),
  stopStarted: vi.fn(),
};

export const services = (
  db: LobeChatDatabase,
  values: Partial<HostServices> = {},
): HostServices => ({
  children: noChildren,
  db,
  deployment,
  signal: vi.fn(async () => create(SignalResponseSchema, { status: SignalStatus.ACCEPTED })),
  stores: hostStores(memoryStore()),
  ...values,
});

export async function collect(stream: AsyncIterable<ExecuteToolEvent>) {
  const events: ExecuteToolEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

/** Runs one request to its reply. */
export async function execute(host: ToolHost, message: ExecuteToolRequest) {
  const [accepted, reply] = await collect(host.execute(message, new AbortController().signal));
  if (accepted?.kind.case !== 'accepted') throw new Error('Not accepted');
  return reply!.kind;
}

export async function executeResult(host: ToolHost, message: ExecuteToolRequest) {
  const reply = await execute(host, message);
  if (reply.case !== 'result') throw new Error(`Got ${reply.case}`);
  return reply.value;
}

export const parse = <T = any>(json: string): T | undefined =>
  json ? JSON.parse(json) : undefined;

/** The tool row as Go stores it by the contract. */
export function storedByGo(result: ToolResult) {
  const extra: ToolReplyMetadata = parse(result.metadataJson) ?? {};
  return {
    content: result.content,
    error: parse(result.errorJson) ?? null,
    metadata: {
      ...extra.metadata,
      toolExecutionTimeMs: extra.executionTime ?? 0,
      toolResultStop: result.stop,
      toolResultSuccess: result.success,
      ...(!!extra.workRegistration && { toolWorkRegistration: extra.workRegistration }),
    },
    state: parse(result.stateJson) ?? null,
  };
}

/** A state of the previous engine with everything its tool transport reads. */
export const fullState = (overrides: Record<string, unknown> = {}) =>
  ({
    activatedStepTools: [
      {
        activatedAtStep: 0,
        id: 'lobe-web-browsing',
        manifest: { api: [], identifier: 'lobe-web-browsing', meta: {} },
        source: 'discovery',
      },
    ],
    binding: {
      device: {
        id: 'device-1',
        systemInfo: { homePath: '/home', workingDirectory: '/work' },
      },
    },
    cost: {
      currency: 'USD',
      llm: { byModel: [], currency: 'USD', total: 0.5 },
      tools: { byTool: [], currency: 'USD', total: 0 },
      total: 0.5,
    },
    discoveredAgentFiles: {
      deviceId: 'device-1',
      dirs: ['/work/src'],
      instructionPaths: ['/work/src/AGENTS.md'],
      skills: [
        { description: 'found later', location: '/work/src/.agents/skills/late', name: 'late' },
      ],
    },
    host: { acceptsImageToolErrorCard: true },
    messages: [],
    modelRuntimeConfig: { model: 'switched-model', provider: 'switched-provider' },
    operationId: ids.turn,
    operationToolSet: {
      enabledToolIds: ['lobe-agent', 'lobe-agent-documents'],
      grantedToolIds: ['lobe-agent', 'lobe-web-browsing', 'pruned'],
      manifestMap: {
        'lobe-agent-documents': { api: [], identifier: 'lobe-agent-documents', meta: {} },
        'lobe-agent': { api: [{ name: 'createTodos' }], identifier: 'lobe-agent', meta: {} },
        'remote': {
          api: [{ name: 'noop' }],
          identifier: 'remote',
          mcpParams: { auth: { token: 'secret' }, type: 'http', url: 'https://mcp.example.com' },
          meta: {},
          type: 'mcp',
        },
      },
      sourceMap: { 'lobe-agent': 'builtin', 'remote': 'mcp' },
      tools: [],
    },
    origin: {
      agentId: ids.agent,
      lineage: { isSubAgent: true },
      projectId: 'project-1',
      topicId: ids.topic,
      trigger: 'chat',
      userId: ids.user,
    },
    plan: {
      eval: { memory: { enabled: true } },
      execution: { deviceId: 'device-1', kind: 'device', target: 'device' },
      skills: {
        enabledPluginIds: ['skill-1'],
        skills: [
          { content: 'long', description: 'd', identifier: 'skill-1', name: 'one' },
          {
            content: 'long',
            description: 'p',
            identifier: 'project:two',
            location: '/work/.agents/skills/two',
            name: 'two',
            source: 'project',
          },
        ],
      },
    },
    principal: {
      actor: { bot: { isOwner: true, platform: 'discord' }, deviceScope: 'personal' },
      audit: { clientIp: '10.0.0.1' },
      policy: { deviceAccess: { canUseDevice: true, reason: 'owner' } },
    },
    status: 'running',
    stepCount: 1,
    usage: {
      humanInteraction: {
        approvalRequests: 0,
        promptRequests: 0,
        selectRequests: 0,
        totalWaitingTimeMs: 0,
      },
      llm: { apiCalls: 1, processingTimeMs: 1, tokens: { input: 1, output: 1, total: 2 } },
      tools: { byTool: [], totalCalls: 0, totalTimeMs: 0 },
    },
    world: {
      agent: {
        agencyConfig: { localSandboxNetwork: true },
        chatConfig: {
          memory: { effort: 'high', toolPermission: 'read-only' },
          toolResultMaxLength: 1000,
        },
        model: 'model',
        provider: 'provider',
      },
      projectInstructions: [{ content: 'rules', path: '/work/AGENTS.md' }],
    },
    ...overrides,
  }) as unknown as AgentState;
