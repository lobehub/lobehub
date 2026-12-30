import { toAtif, type TopicTranscript } from '../../apps/cli/src/commands/topic/atif';
import { type Api, createApi } from './api';
import { type EvalState, readState, writeState } from './state';

export interface RunRequest {
  instruction: string;
  /** Streamable HTTP or SSE servers the agent gets. */
  mcpServers?: { name: string; url: string }[];
  model: string;
  provider: string;
  systemPrompt?: string;
  /** Built-in tools to switch on, by identifier. */
  tools?: string[];
}

const ENDED = new Set(['abandoned', 'done', 'error', 'interrupted', 'waiting_for_human']);
const POLL_MS = 1000;
/** Answers in a row that may fail before the run counts as lost. */
const MAX_MISSES = 10;

const getStatus = (api: Api, operationId: string) =>
  api('query', 'aiAgent.getOperationStatus', { operationId });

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

  const { agentId } = await api('mutation', 'agent.createAgent', {
    config: {
      model: request.model,
      plugins: [...(request.tools ?? []), ...servers.map(({ name }) => name)],
      provider: request.provider,
      systemRole: request.systemPrompt ?? '',
      title: 'Lobe AI',
    },
  });
  const started = await api('mutation', 'aiAgent.execAgent', {
    agentId,
    prompt: request.instruction,
    // Nobody is there to approve a tool call.
    userInterventionConfig: { approvalMode: 'headless' },
  });
  const { operationId, topicId } = started;
  if (topicId) save({ ...state, operationId, topicId });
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
    if (page.items.length === 0 || items.length >= (page.total ?? 0)) return { ...page, items };
  }
};

/** How the run ended, or how far it is, with its trajectory in ATIF. */
export const result = async (state: EvalState = readState()) => {
  const { operationId, topicId, url } = state;
  if (!operationId || !topicId) throw new Error('There is no run in this container.');

  const api = createApi(state);
  const [status, transcript, version] = await Promise.all([
    getStatus(api, operationId),
    readTranscript(api, topicId),
    fetch(`${url}/api/version`).then(async (response) => (await response.json()).version),
  ]);
  const current = status?.currentState ?? {};
  return {
    cost: current.cost?.total,
    error: current.error,
    status: current.status,
    steps: current.stepCount,
    tokens: current.usage?.llm?.tokens,
    trajectory: toAtif(transcript, version),
    version,
  };
};
