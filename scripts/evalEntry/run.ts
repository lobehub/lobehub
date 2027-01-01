import { toAtif, type TopicTranscript } from '../../apps/cli/src/commands/topic/atif';
import { type Account, fillAccount, readTables } from './account';
import { type Api, createApi } from './api';
import { LOCAL_SYSTEM_URL } from './env';
import { type EvalState, readState, writeState } from './state';

export interface RunRequest {
  account?: Account;
  instruction: string;
  /** Steps the agent may take: a model answer is one, and the tools it calls are another. */
  maxSteps?: number;
  /** Streamable HTTP or SSE servers the agent gets. */
  mcpServers?: { name: string; url: string }[];
  model: string;
  provider: string;
  /** Built-in web search mode (`off`, `auto`, `on`); omitted keeps LobeHub's default. */
  searchMode?: 'auto' | 'off' | 'on';
  systemPrompt?: string;
  /** The agent's name, which it is told. */
  title?: string;
  /** Tool-resolution mode: `custom` loads only `tools` and `mcpServers`, without default always-on tools. */
  toolMode?: 'agent' | 'chat' | 'custom';
  /** Built-in tools to switch on, by identifier. */
  tools?: string[];
}

const ENDED = new Set(['abandoned', 'done', 'error', 'interrupted', 'waiting_for_human']);
const LOCAL_SYSTEM = 'lobe-local-system';
/** `EVAL_DEVICE_ID` of the server. */
const DEVICE_ID = 'eval-local-system';
const POLL_MS = 1000;
/** Answers in a row that may fail before the run counts as lost. */
const MAX_MISSES = 10;

const getStatus = (api: Api, operationId: string) =>
  api('query', 'aiAgent.getOperationStatus', { operationId });

/** Make the task's machine the computer the agent works on, in the directory its commands start in. */
const connectLocalSystem = async (api: Api) => {
  const response = await fetch(`${LOCAL_SYSTEM_URL}/system-info`, { body: '{}', method: 'POST' });
  const { hostname, systemInfo } = await response.json();
  await api('mutation', 'device.register', {
    deviceId: DEVICE_ID,
    hostname,
    identitySource: 'fallback',
    platform: 'linux',
  });
  await api('mutation', 'device.updateDevice', {
    defaultCwd: systemInfo.workingDirectory,
    deviceId: DEVICE_ID,
  });
};

/** Ask one question, and return once the agent is done with it. */
export const run = async (
  request: RunRequest,
  state: EvalState = readState(),
  save: (state: EvalState) => void = writeState,
) => {
  const api = createApi(state);
  const servers = request.mcpServers ?? [];
  for (const { name, url } of servers) {
    const { id } = await api('mutation', 'connector.create', {
      identifier: name,
      mcpConnectionType: 'http',
      mcpServerUrl: url,
      name,
      sourceType: 'custom',
    });
    await api('mutation', 'connector.syncTools', { id });
  }

  const local = request.tools?.includes(LOCAL_SYSTEM);
  if (local) await connectLocalSystem(api);

  const chatConfig = {
    ...(request.searchMode && { searchMode: request.searchMode }),
    ...(request.toolMode && { toolMode: request.toolMode }),
  };

  const { agentId } = await api('mutation', 'agent.createAgent', {
    config: {
      ...(local && { agencyConfig: { executionTarget: 'local' } }),
      ...(Object.keys(chatConfig).length > 0 && { chatConfig }),
      model: request.model,
      plugins: [...new Set([...(request.tools ?? []), ...servers.map(({ name }) => name)])],
      provider: request.provider,
      systemRole: request.systemPrompt ?? '',
      title: request.title ?? 'Lobe AI',
    },
  });
  if (request.account) await fillAccount(api, request.account, agentId);
  const started = await api('mutation', 'aiAgent.execAgent', {
    agentId,
    ...(local && { localDeviceId: DEVICE_ID }),
    maxSteps: request.maxSteps,
    prompt: request.instruction,
    // Nobody is there to approve a tool call.
    userInterventionConfig: { approvalMode: 'headless' },
  });
  const { operationId, topicId } = started;
  const tables = Object.keys(request.account?.tables ?? {});
  if (topicId) save({ ...state, operationId, tables, topicId });
  if (!started.success)
    throw new Error(`The run did not start: ${started.error ?? started.message}`);

  for (let misses = 0; ;) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    try {
      const status = await getStatus(api, operationId);
      if (status?.isCompleted || ENDED.has(status?.currentState?.status)) return;
      misses = 0;
    } catch (error) {
      misses += 1;
      if (misses === MAX_MISSES) throw error;
    }
  }
};

const readTranscript = async (api: Api, topicId: string): Promise<TopicTranscript> => {
  const items: TopicTranscript['items'] = [];
  for (;;) {
    const page = await api<TopicTranscript>('query', 'topic.getTopicTranscript', {
      includeMessages: true,
      limit: 500,
      offset: items.length,
      topicId,
    });
    items.push(...page.items);
    if (page.items.length === 0 || items.length >= (page.total ?? 0)) {
      // A sub-agent has a conversation of its own; what it answered is in this one as a tool's result.
      return { ...page, items: items.filter(({ threadId }) => !threadId) };
    }
  }
};

/** How the run ended, or how far it is, with its trajectory in ATIF and the tables it was given. */
export const result = async (state: EvalState = readState(), read = readTables) => {
  const { operationId, topicId, url } = state;
  if (!operationId || !topicId) throw new Error('There is no run in this container.');

  const api = createApi(state);
  const [status, transcript, tables, version] = await Promise.all([
    getStatus(api, operationId),
    readTranscript(api, topicId),
    state.tables?.length ? read(state.tables) : undefined,
    fetch(`${url}/api/version`).then(async (response) => (await response.json()).version),
  ]);
  const current = status?.currentState ?? {};
  return {
    cost: current.cost?.total,
    error: current.error,
    status: current.status,
    steps: current.stepCount,
    tables,
    tokens: current.usage?.llm?.tokens,
    trajectory: toAtif(transcript, version),
    version,
  };
};
