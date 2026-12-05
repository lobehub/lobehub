import type { LobeChatDatabase } from '@lobechat/database';
import { TRPCError } from '@trpc/server';
import debug from 'debug';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';

import { agentOperations, agents } from '@/database/schemas';
import { createAgentNotifyRouter } from '@/server/routers/lambda/agentNotify';

import { EXTERNAL_INBOX_METADATA_KEY, type ExternalInboxEntry, isInboxAgent } from './entry';

const log = debug('lobe-server:agent-inbox');

export { EXTERNAL_INBOX_METADATA_KEY, type ExternalInboxEntry } from './entry';

export interface AgentInboxRun {
  /** The run's id: reply to it at `/api/v1/agent/inbox/runs/{id}/reply`. */
  id: string;
  /** Everything the agent needs to answer, as one text. */
  prompt: string;
  queuedAt: string;
  state: ExternalInboxEntry['state'];
}

/** An open run with what the owner's view adds: where it was asked and when it was taken. */
export interface AgentInboxOpenRun extends AgentInboxRun {
  /** The run answers a Channel message. */
  channel: boolean;
  takenAt?: string;
  topicId: string | null;
}

/** How many queued runs one read returns, oldest first. */
const MAX_RUNS_PER_READ = 20;

export class AgentInboxError extends Error {
  constructor(
    readonly status: 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

const inboxEntry = (metadata: unknown): ExternalInboxEntry | undefined => {
  const entry = (metadata as Record<string, unknown> | null)?.[EXTERNAL_INBOX_METADATA_KEY];
  return entry && typeof entry === 'object' ? (entry as ExternalInboxEntry) : undefined;
};

/**
 * The agent inbox of a hosted External Agent: one that runs on its own platform, so LobeHub has
 * no machine to send its runs to. Its runs are queued on their operation rows
 * (`heteroDispatch/inbox.ts`); the agent reads them and posts each reply with its inbox key.
 *
 * The key speaks for that agent alone. A reply goes through `agentNotify.notify` bound to the
 * run (`heteroOperationScope`), exactly like a device run's own `agent:notify` token: only that
 * run's topic, only as the agent, never a new turn. Nothing reaches any machine, and the key
 * reaches no other LobeHub API.
 */
export class AgentInboxService {
  constructor(
    private readonly db: LobeChatDatabase,
    /** The key's owner. */
    private readonly userId: string,
    private readonly workspaceId: string | undefined,
    private readonly agentId: string,
  ) {}

  /**
   * The key still speaks for its agent only while the key's owner keeps it, in the key's scope,
   * as a hosted External Agent: moving, deleting or reconnecting the agent mutes old keys.
   */
  private assertAgent = async () => {
    const [agent] = await this.db
      .select({
        agencyConfig: agents.agencyConfig,
        userId: agents.userId,
        workspaceId: agents.workspaceId,
      })
      .from(agents)
      .where(eq(agents.id, this.agentId))
      .limit(1);
    if (
      !agent ||
      agent.userId !== this.userId ||
      (agent.workspaceId ?? undefined) !== this.workspaceId ||
      !isInboxAgent(agent)
    ) {
      throw new AgentInboxError(403, 'This key no longer speaks for a hosted agent');
    }
  };

  private readOpenRuns = async (): Promise<AgentInboxOpenRun[]> => {
    await this.assertAgent();

    const rows = await this.db
      .select({
        createdAt: agentOperations.createdAt,
        id: agentOperations.id,
        metadata: agentOperations.metadata,
        topicId: agentOperations.topicId,
      })
      .from(agentOperations)
      .where(
        and(
          eq(agentOperations.agentId, this.agentId),
          eq(agentOperations.status, 'running'),
          isNotNull(sql`${agentOperations.metadata} -> ${EXTERNAL_INBOX_METADATA_KEY}::text`),
        ),
      )
      .orderBy(asc(agentOperations.createdAt))
      .limit(MAX_RUNS_PER_READ);

    return rows.flatMap((row) => {
      const entry = inboxEntry(row.metadata);
      return entry
        ? [
            {
              channel: !!entry.channel,
              id: row.id,
              prompt: entry.prompt,
              queuedAt: entry.queuedAt,
              state: entry.state,
              takenAt: entry.takenAt,
              topicId: row.topicId,
            },
          ]
        : [];
    });
  };

  /**
   * The open runs as the agent's owner sees them in the app. Looking is not the agent showing up,
   * so nothing is marked taken and no lease is refreshed.
   */
  peekRuns = async (): Promise<AgentInboxOpenRun[]> => this.readOpenRuns();

  /** The open runs queued for the agent, oldest first; reading them marks them taken. */
  listRuns = async (): Promise<AgentInboxRun[]> => {
    const runs = (await this.readOpenRuns()).map(({ id, prompt, queuedAt, state }) => ({
      id,
      prompt,
      queuedAt,
      state,
    }));

    const fresh = runs.filter((run) => run.state === 'pending');
    if (fresh.length > 0) {
      const takenAt = new Date().toISOString();
      // Reading a run is the agent showing up for it: refresh the run's lease too, so a hosted
      // agent that answers slowly is not retired as silent while it works.
      await this.db
        .update(agentOperations)
        .set({
          metadata: sql`jsonb_set(${agentOperations.metadata}, ${`{${EXTERNAL_INBOX_METADATA_KEY}}`}::text[], (${agentOperations.metadata} -> ${EXTERNAL_INBOX_METADATA_KEY}::text) || ${JSON.stringify({ state: 'taken', takenAt })}::jsonb)`,
          updatedAt: new Date(),
        })
        .where(
          and(
            inArray(
              agentOperations.id,
              fresh.map((run) => run.id),
            ),
            eq(agentOperations.status, 'running'),
          ),
        );
    }

    return runs;
  };

  /**
   * Post the agent's reply to one of its runs and settle the run: `content` is its answer, or
   * `error` fails the run with that reason. A run that already ended answers 409.
   */
  reply = async (
    runId: string,
    params: { content?: string; error?: { message: string; type?: string } },
  ): Promise<{ messageId?: string }> => {
    await this.assertAgent();

    const [operation] = await this.db
      .select()
      .from(agentOperations)
      .where(and(eq(agentOperations.id, runId), eq(agentOperations.agentId, this.agentId)))
      .limit(1);
    if (!operation || !inboxEntry(operation.metadata) || !operation.topicId) {
      throw new AgentInboxError(404, 'No such run in this agent’s inbox');
    }
    if (operation.status !== 'running') {
      throw new AgentInboxError(409, 'This run has already ended');
    }

    // The run's own identity, as its `agent:notify` token would carry it: the person it runs for,
    // bound to this one operation.
    const caller = createAgentNotifyRouter().createCaller({
      heteroOperationCapabilities: ['agent:notify'],
      heteroOperationScope: operation.id,
      userId: operation.userId,
      workspaceId: operation.workspaceId ?? undefined,
    } as never);
    const target = {
      agentId: this.agentId,
      operationId: operation.id,
      role: 'assistant' as const,
      topicId: operation.topicId,
    };

    try {
      let messageId: string | undefined;
      if (params.content?.trim()) {
        const written = await caller.notify({ ...target, content: params.content });
        messageId = written.messageId;
      }
      await caller.notify({
        ...target,
        content: '',
        done: true,
        ...(params.error && { error: params.error }),
      });
      return { messageId };
    } catch (error) {
      log('reply to run %s failed: %O', runId, error);
      if (error instanceof TRPCError && error.code === 'FORBIDDEN') {
        throw new AgentInboxError(403, error.message);
      }
      throw error;
    }
  };
}

export { AGENT_INBOX_KEY_DEFAULT_DAYS, AGENT_INBOX_KEY_MAX_DAYS, createAgentInboxKey } from './key';
