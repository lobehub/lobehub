import type { LobeChatDatabase } from '@lobechat/database';
import { TRPCError } from '@trpc/server';
import debug from 'debug';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';

import { agentInboxSources } from '@/business/server/agentInboxSources';
import {
  getAgentInboxWebhook,
  removeAgentInboxWebhook,
  setAgentInboxWebhook,
} from '@/business/server/agentInboxWebhook';
import { agentOperations, agents } from '@/database/schemas';
import { legacyOperation } from '@/database/utils/operationSource';
import { createAgentNotifyRouter } from '@/server/routers/lambda/agentNotify';
import { HETERO_OPERATION_SILENCE_MS } from '@/server/services/agentRuntime/operationLease';
import { signalRunMeter } from '@/server/services/agentRuntime/runMeterReport';

import { EXTERNAL_INBOX_METADATA_KEY, type ExternalInboxEntry, isInboxAgent } from './entry';
import {
  AgentInboxError,
  type AgentInboxOpenRun,
  type AgentInboxReplyParams,
  type AgentInboxRun,
  type AgentInboxSource,
  type AgentInboxSourceContext,
  type AgentInboxWebhook,
  type AgentInboxWebhookInput,
} from './types';

const log = debug('lobe-server:agent-inbox');

export { EXTERNAL_INBOX_METADATA_KEY, type ExternalInboxEntry } from './entry';
export {
  AgentInboxError,
  type AgentInboxOpenRun,
  type AgentInboxReplyParams,
  type AgentInboxRun,
  type AgentInboxSource,
  type AgentInboxSourceContext,
  type AgentInboxWebhook,
  type AgentInboxWebhookInput,
} from './types';

/** How many queued runs one read returns, oldest first. */
const MAX_RUNS_PER_READ = 20;

/** Oldest first, at most one read's worth. */
const oldestFirst = (runs: AgentInboxOpenRun[]) =>
  runs.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt)).slice(0, MAX_RUNS_PER_READ);

/** A `taken` patch for an operation's inbox entry. */
const takenPatch = (takenAt: string) =>
  sql`jsonb_set(${agentOperations.metadata}, ${`{${EXTERNAL_INBOX_METADATA_KEY}}`}::text[], (${agentOperations.metadata} -> ${EXTERNAL_INBOX_METADATA_KEY}::text) || ${JSON.stringify({ state: 'taken', takenAt })}::jsonb)`;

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
    /** The deployment's other sources of work; see `@/business/server/agentInboxSources`. */
    private readonly sources: AgentInboxSource[] = agentInboxSources,
  ) {}

  private get context(): AgentInboxSourceContext {
    return {
      agentId: this.agentId,
      db: this.db,
      userId: this.userId,
      workspaceId: this.workspaceId,
    };
  }

  /** The source a run id belongs to; undefined for a run queued on an operation. */
  private sourceOf = (runId: string) => this.sources.find((source) => source.owns(runId));

  /**
   * The key still speaks for its agent only while the key's owner keeps it, in the key's scope,
   * as a hosted External Agent: moving, deleting or reconnecting the agent mutes old keys.
   * Every inbox call checks it; a caller that acts for the agent outside these calls (a deployment's
   * MCP Events subscription) checks it first.
   */
  assertAgent = async () => {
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

  /** The runs queued on the agent's operations. */
  private readOperationRuns = async (): Promise<AgentInboxOpenRun[]> => {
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
          legacyOperation(),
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

  /** The endpoint the agent is woken at, if it registered one. */
  getWebhook = async (): Promise<AgentInboxWebhook | null> => {
    await this.assertAgent();
    return getAgentInboxWebhook(this.context);
  };

  /**
   * Register (or replace) the endpoint the agent is woken at when a run is queued for it. The
   * deployment tries it once before keeping it, so a wrong URL or key fails here, not silently.
   */
  setWebhook = async (input: AgentInboxWebhookInput): Promise<AgentInboxWebhook> => {
    await this.assertAgent();
    return setAgentInboxWebhook(this.context, input);
  };

  /** Stop waking the agent; it reads its inbox when it chooses. Idempotent. */
  removeWebhook = async (): Promise<void> => {
    await this.assertAgent();
    await removeAgentInboxWebhook(this.context);
  };

  /**
   * The open runs as the agent's owner sees them in the app. Looking is not the agent showing up,
   * so nothing is marked taken and no lease is refreshed.
   */
  peekRuns = async (): Promise<AgentInboxOpenRun[]> => {
    await this.assertAgent();
    const ctx = this.context;
    const runs = await this.readOperationRuns();
    for (const source of this.sources) runs.push(...(await source.peek(ctx)));
    return oldestFirst(runs);
  };

  /** The open runs queued for the agent, oldest first; reading them marks them taken. */
  listRuns = async (): Promise<AgentInboxRun[]> => {
    await this.assertAgent();
    const own = await this.readOperationRuns();

    const fresh = own.filter((run) => run.state === 'pending');
    if (fresh.length > 0) {
      // Reading a run is the agent showing up for it: refresh the run's lease too, so a hosted
      // agent that answers slowly is not retired as silent while it works.
      const taken = await this.db
        .update(agentOperations)
        .set({ metadata: takenPatch(new Date().toISOString()), updatedAt: new Date() })
        .where(
          and(
            inArray(
              agentOperations.id,
              fresh.map((run) => run.id),
            ),
            eq(agentOperations.status, 'running'),
            legacyOperation(),
          ),
        )
        .returning({ id: agentOperations.id, userId: agentOperations.userId });
      await Promise.all(taken.map((run) => this.markWorking(run)));
    }

    const ctx = this.context;
    const others: AgentInboxOpenRun[] = [];
    for (const source of this.sources) others.push(...(await source.list(ctx)));

    return oldestFirst([...own, ...others]).map(({ id, prompt, queuedAt, state }) => ({
      id,
      prompt,
      queuedAt,
      state,
    }));
  };

  /** The agent took the run, so its time counts from here. */
  private markWorking = async ({ id, userId }: { id: string; userId: string | null }) => {
    if (userId) await signalRunMeter({ operationId: id, state: 'working', userId });
  };

  /** One of the agent's open runs queued on an operation; 404 or 409 otherwise. */
  private openOperation = async (runId: string) => {
    const [operation] = await this.db
      .select()
      .from(agentOperations)
      .where(
        and(
          legacyOperation(),
          eq(agentOperations.id, runId),
          eq(agentOperations.agentId, this.agentId),
        ),
      )
      .limit(1);
    const entry = operation && inboxEntry(operation.metadata);
    if (!operation || !entry || !operation.topicId) {
      throw new AgentInboxError(404, 'No such run in this agent’s inbox');
    }
    if (operation.status !== 'running') {
      throw new AgentInboxError(409, 'This run has already ended');
    }
    return { entry, operation: { ...operation, topicId: operation.topicId } };
  };

  /**
   * Post the agent's reply to one of its runs and settle the run: `content` is its answer, or
   * `error` fails the run with that reason. A run that already ended answers 409.
   */
  reply = async (runId: string, params: AgentInboxReplyParams): Promise<{ messageId?: string }> => {
    await this.assertAgent();
    const source = this.sourceOf(runId);
    if (source) return source.reply(this.context, runId, params);

    const { operation } = await this.openOperation(runId);
    return this.settleOperation(operation, params);
  };

  /**
   * The agent is working on a run: until `expiresAt` it shows as working. Call it when starting
   * and again while still at it; a run whose typing lapses without a reply goes back to waiting.
   */
  typing = async (runId: string): Promise<{ expiresAt: string }> => {
    await this.assertAgent();
    const source = this.sourceOf(runId);
    if (source) return source.typing(this.context, runId);

    const { entry, operation } = await this.openOperation(runId);
    const now = new Date();
    // The operation's lease is its `updatedAt`; working on the run also takes it.
    await this.db
      .update(agentOperations)
      .set({
        ...(entry.state === 'pending' && { metadata: takenPatch(now.toISOString()) }),
        updatedAt: now,
      })
      .where(
        and(
          legacyOperation(),
          eq(agentOperations.id, operation.id),
          eq(agentOperations.status, 'running'),
        ),
      );
    await this.markWorking(operation);
    return { expiresAt: new Date(now.getTime() + HETERO_OPERATION_SILENCE_MS).toISOString() };
  };

  /** The agent will not answer the run: it ends with no reply, and no failure. */
  decline = async (runId: string, params: { reason?: string } = {}): Promise<void> => {
    await this.assertAgent();
    const source = this.sourceOf(runId);
    if (source) return source.decline(this.context, runId, params);

    const { operation } = await this.openOperation(runId);
    log('run %s declined: %s', runId, params.reason ?? '(no reason)');
    await this.settleOperation(operation, {});
  };

  /** Writes the reply (if any) through the run's own `agent:notify` identity and ends the run. */
  private settleOperation = async (
    operation: {
      id: string;
      topicId: string;
      userId: string | null;
      workspaceId: string | null;
    },
    params: AgentInboxReplyParams,
  ): Promise<{ messageId?: string }> => {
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
      log('settling run %s failed: %O', operation.id, error);
      if (error instanceof TRPCError && error.code === 'FORBIDDEN') {
        throw new AgentInboxError(403, error.message);
      }
      throw error;
    }
  };
}

export { AGENT_INBOX_KEY_DEFAULT_DAYS, AGENT_INBOX_KEY_MAX_DAYS, createAgentInboxKey } from './key';
