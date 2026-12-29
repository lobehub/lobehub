import { randomUUID } from 'node:crypto';

import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { GatewayMuxClient } from '@lobechat/agent-gateway-client';

import { getTrpcClient, type TrpcClient } from '../../../src/api/client';
import { resolveAgentGatewayUrl, resolveServerUrl } from '../../../src/settings';
import { readCcTrace } from './ccTrace';
import { gatewayMismatch } from './gatewayGuard';
import type { WebTextReplica } from './longAnswer';
import type { ClientMark, ReceivedEvent, ScenarioName, TurnRecord } from './metrics';

/** Mirrors the Web composer (`src/services/aiAgent.ts`): protocol v2 delivery. */
const CLIENT_PROTOCOL_VERSION = 2;
const STREAM_FEATURES = ['file_works', 'member_runtime_end'];

/** What a `message_patch` touches and whether any of it is something to read. */
export const patchEvidence = (
  upserts: unknown,
): Pick<ReceivedEvent, 'patchedContent' | 'patchedMessageIds'> => {
  const messages = (Array.isArray(upserts) ? upserts : [])
    .map((upsert) => upsert?.message)
    .filter((message): message is Record<string, any> => !!message && typeof message === 'object');
  return {
    patchedContent: messages.some(
      (message) =>
        (typeof message.content === 'string' && message.content.length > 0) ||
        (typeof message.reasoning?.content === 'string' && message.reasoning.content.length > 0) ||
        (Array.isArray(message.tools) && message.tools.length > 0),
    ),
    patchedMessageIds: messages
      .map((message) => message.id)
      .filter((id): id is string => typeof id === 'string'),
  };
};

export interface TurnInput {
  agentId: string;
  /** What to do when Claude Code asks for permission. */
  approval?: 'approve' | 'reject';
  fileIds?: string[];
  permissionMode?: 'bypassPermissions' | 'default';
  prompt: string;
  scenario: ScenarioName;
  /** Rebuild the streamed text the way the Web does (the `long` scenario). */
  textReplica?: WebTextReplica;
  /** Give up on a turn that never ends. */
  timeoutMs: number;
  /** Continue this topic (Claude Code resumes its session) instead of opening one. */
  topicId?: string;
}

export interface BenchSessionOptions {
  /**
   * Where the device's Claude Code shim (`ccShim/`) writes its per-operation
   * stdout traces. Only meaningful when the device runs on this machine.
   */
  ccTraceDir?: string;
}

export interface TurnHooks {
  /** Called once the operation is known; not awaited, so the stream is read on time. */
  onOperation?: (operationId: string) => void;
}

/**
 * A bench client that behaves like the Web app on a gateway-mode Claude Code
 * agent: one page-wide multiplexed socket dialed up front, `execAgent` with the
 * Web's protocol and stream features, and approvals resolved through the same
 * durable source path the approval card uses.
 */
export class BenchSession {
  /** Tool calls whose approval is being resolved (set before the first await). */
  private readonly resolving = new Set<string>();

  private constructor(
    private readonly client: TrpcClient,
    private readonly mux: GatewayMuxClient,
    private readonly options: BenchSessionOptions,
  ) {}

  static async open(options: BenchSessionOptions = {}): Promise<BenchSession> {
    const client = await getTrpcClient();
    const gatewayUrl = resolveAgentGatewayUrl();
    if (!gatewayUrl) throw new Error('No agent gateway URL is configured');
    // Never offer this server's gateway token to a gateway that is not its own.
    const config = (await client.config.getGlobalConfig.query()) as {
      serverConfig?: { agentGatewayUrl?: string };
    };
    const mismatch = gatewayMismatch({
      advertisedGatewayUrl: config?.serverConfig?.agentGatewayUrl,
      gatewayUrl,
      serverUrl: resolveServerUrl(),
    });
    if (mismatch) throw new Error(mismatch);
    const mux = new GatewayMuxClient({
      gatewayUrl,
      getToken: async () => (await client.aiAgent.issueGatewayUserToken.query()).token,
      keepAlive: true,
    });
    // The Web app dials on app entry, so a send never pays for the handshake.
    await mux.connect();
    return new BenchSession(client, mux, options);
  }

  close() {
    this.mux.disconnect();
  }

  /**
   * Ask the agent's device to prewarm Claude Code for the next send, as the
   * Web composer does when a topic opens or the user types.
   */
  async prewarm(params: { agentId: string; deviceId: string; topicId?: string }) {
    return this.client.aiAgent.prewarmHeteroAgent.mutate(params);
  }

  /** Assistant texts stored for a topic, oldest first: what a reload shows. */
  async storedAssistantTexts(agentId: string, topicId: string): Promise<string[]> {
    const rows = (await this.client.message.getMessages.query({ agentId, topicId } as any)) as {
      content?: string | null;
      role?: string;
    }[];
    return rows
      .filter((row) => row.role === 'assistant' && typeof row.content === 'string')
      .map((row) => row.content as string);
  }

  async runTurn(input: TurnInput, hooks: TurnHooks = {}): Promise<TurnRecord> {
    const events: ReceivedEvent[] = [];
    const marks: Partial<Record<ClientMark, number>> = {};
    const record: TurnRecord = { events, marks, scenario: input.scenario };

    const sentAt = performance.now();
    const sentAtEpoch = Date.now();
    record.sentAtEpoch = sentAtEpoch;
    const since = () => Math.round(performance.now() - sentAt);

    let settle!: () => void;
    let fail!: (error: Error) => void;
    const ended = new Promise<void>((resolve, reject) => {
      settle = resolve;
      fail = reject;
    });
    // Frames can arrive before `execAgent` answers; keep them until we know the
    // operation, the same way the Web buffers its early gateway events.
    const onEvent = (event: AgentStreamEvent) => {
      const data = event.data as Record<string, any> | undefined;
      events.push({
        at: since(),
        detail:
          data?.phase === 'permission_mode'
            ? `permission_mode:${data.permissionMode}${data.fallback ? `(fallback ${data.fallback})` : ''}`
            : // How the run ended is what the Web settles the run on (failed / cancelled / completed).
              event.type === 'agent_runtime_end'
              ? data?.reason
              : (data?.chunkType ?? data?.phase),
        ...(event.type === 'message_patch' && patchEvidence(data?.upserts)),
        serverTimestamp: event.timestamp,
        type: event.type,
      });
      input.textReplica?.apply(event.type, data);
      if (event.type === 'agent_intervention_request' && input.approval) {
        void this.resolveApproval(record, input, data?.toolCallId, since).catch(fail);
      }
      // A failed run is not a latency sample: fail the bench instead.
      if (event.type === 'error')
        fail(new Error(`turn failed: ${data?.message ?? JSON.stringify(data)}`));
      if (event.type === 'agent_runtime_end') settle();
    };

    const result = (await this.client.aiAgent.execAgent
      .mutate({
        agentId: input.agentId,
        appContext: {
          ...(input.topicId ? { topicId: input.topicId } : {}),
          ...(!input.topicId && input.permissionMode
            ? { initialTopicMetadata: { heteroPermissionMode: input.permissionMode } }
            : {}),
        },
        clientProtocol: CLIENT_PROTOCOL_VERSION,
        ...(input.fileIds?.length ? { fileIds: input.fileIds } : {}),
        prompt: input.prompt,
        streamFeatures: STREAM_FEATURES,
      } as any)
      .catch((error: { data?: { code?: string } }) => {
        // The CLI calls into its current workspace, which may not own the agent.
        if (error?.data?.code === 'NOT_FOUND') {
          throw new Error(
            `Agent ${input.agentId} was not found in the CLI's current workspace; set LOBEHUB_WORKSPACE_ID to the workspace that owns it ("personal" for a personal agent)`,
            { cause: error },
          );
        }
        throw error;
      })) as { operationId?: string; success?: boolean; topicId?: string; error?: string };
    marks.ack = since();
    if (!result.success || !result.operationId)
      throw new Error(`execAgent failed: ${result.error ?? JSON.stringify(result)}`);
    record.operationId = result.operationId;
    record.topicId = result.topicId;
    hooks.onOperation?.(result.operationId);

    // From the start of the stream: the hub replays what was emitted before we
    // subscribed, and those replays are timestamped on arrival like the Web's.
    const subscription = this.mux.subscribe(result.operationId, { lastEventId: '0' });
    subscription.on('agent_event', onEvent);

    const timeout = setTimeout(
      () => fail(new Error(`turn did not end within ${input.timeoutMs}ms`)),
      input.timeoutMs,
    );
    try {
      await ended;
    } finally {
      clearTimeout(timeout);
      subscription.unsubscribe();
    }
    if (this.options.ccTraceDir) {
      const trace = readCcTrace(this.options.ccTraceDir, result.operationId, sentAtEpoch);
      if (trace) {
        record.cc = trace.marks;
        record.ccTexts = trace.texts;
      }
    }
    return record;
  }

  /**
   * Do what the Claude Code permission card does: reload the topic's rows (the
   * card renders from the tool row's `pluginIntervention`), then pick the
   * card's "Allow" or "Deny" option through the source path
   * (`submitHeteroIntervention` → `select_provider_option`).
   */
  private async resolveApproval(
    record: TurnRecord,
    input: TurnInput,
    toolCallId: string | undefined,
    since: () => number,
  ) {
    if (!toolCallId || record.marks.resolveSent !== undefined) return;
    // `resolveSent` is only stamped after the row lookup below, so a repeated
    // request frame arriving meanwhile would resolve the same card twice.
    if (this.resolving.has(toolCallId)) return;
    this.resolving.add(toolCallId);
    const tool = await this.findPendingToolRow(input.agentId, record.topicId!, toolCallId);
    record.marks.approvalCard = since();
    if (!tool) throw new Error(`approval card row for ${toolCallId} was not found`);
    record.approvalToolMessageId = tool.id;

    record.marks.resolveSent = since();
    await this.client.aiAgent.resolveAgentInterventionBySource.mutate({
      action: {
        optionId: input.approval === 'approve' ? 'allow' : 'deny',
        type: 'select_provider_option',
      },
      batchId: tool.batchId,
      operationId: tool.operationId,
      resolutionRequestId: randomUUID(),
      streamFeatures: STREAM_FEATURES,
      targets: [{ toolCallId, toolMessageId: tool.id }],
    } as any);
    record.marks.resolveAck = since();
  }

  private async findPendingToolRow(agentId: string, topicId: string, toolCallId: string) {
    // The request frame can beat the row's commit by a few ms on a cold
    // replica; the Web re-reads on the next frame, so retry briefly here too.
    for (let attempt = 0; attempt < 20; attempt++) {
      const rows = (await this.client.message.getMessages.query({ agentId, topicId } as any)) as {
        id: string;
        pluginIntervention?: { batchId?: string; operationId?: string; status?: string };
        tool_call_id?: string;
      }[];
      const row = rows.find((message) => message.tool_call_id === toolCallId);
      const intervention = row?.pluginIntervention;
      if (row && intervention?.batchId && intervention.operationId)
        return { batchId: intervention.batchId, id: row.id, operationId: intervention.operationId };
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return undefined;
  }
}
