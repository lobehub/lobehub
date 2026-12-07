import {
  APPROVAL_WAIT_ESCALATION_MS,
  GOAL_CLARIFICATION_TITLE,
  GOAL_MACHINE_GATE_TITLE,
} from '@lobechat/const/goal';
import type {
  GoalGraphDecision,
  GoalGraphEdge,
  GoalGraphEvent,
  GoalGraphNode,
  GoalGraphSnapshot,
  GoalItem,
  GoalNodeAcceptance,
  GoalNodeWorkVersionRelation,
  GoalReportState,
  GoalSpend,
  WorkType,
} from '@lobechat/types';
import { experimentMembers } from '@lobechat/utils/goalGraph';
import { isClosedByRetirement } from '@lobechat/utils/verify/acceptanceStatus';

/**
 * Read model for the Goal process-control surface.
 *
 * Everything here is derived from one `goal.graph` snapshot — the server has no
 * frontier projection and no per-node attempt/cost roll-up, so the client
 * reproduces the coordinator's own selection rule
 * (`GoalService.tick`) and reads the append-only `goal_events` trail for the
 * per-node attempt ledger. Anything that cannot be derived honestly is left
 * `undefined` and the UI omits it rather than inventing a value.
 */

/** Mirrors the reclaim window the coordinator uses when a Task holds no lease. */
const DEFAULT_LEASE_TIMEOUT_MS = 15 * 60 * 1000;

/** Mirrors the coordinator's grace period for a delivered task's verification. */
const VERIFY_SETTLE_GRACE_MS = 60 * 60 * 1000;

/** How many just-finished tasks stay visible so the list fades instead of items vanishing. */
export const RECENT_DONE = 2;

const TERMINAL_NODE_STATUSES = new Set(['resolved', 'rejected', 'retired']);

/**
 * A retired node's delivery is discarded, so its acceptance no longer waits on
 * anyone. The server closes it on retirement; this covers rows retired before
 * it did, and a round that landed after — neither should ask for a sign-off.
 */
const nodeAcceptance = (node: GoalGraphNode, acceptance: GoalNodeAcceptance): GoalNodeAcceptance =>
  node.status === 'retired' && isClosedByRetirement(acceptance.status)
    ? { ...acceptance, status: 'closed' }
    : acceptance;

export type GoalAttemptOutcome = 'passed' | 'failed' | 'retired' | 'running';

export interface GoalAttempt {
  endedAt?: Date;
  /** 1-based attempt number on its node. */
  index: number;
  outcome: GoalAttemptOutcome;
  /** The `reason` the coordinator recorded on the closing event. */
  reason?: string;
  startedAt: Date;
  taskId?: string;
}

/**
 * One deliverable a task produced, named rather than counted. `link` keeps the
 * relation so a future `input` / `supports` link can render differently without
 * another shape.
 */
export interface GoalArtifactView {
  /**
   * Set when a document deliverable is bound to an agent, which is what makes
   * it openable in-app. The link itself addresses {@link resourceId}.
   */
  agentDocumentId?: string;
  createdAt: Date;
  /** `file` Work only — its file-store id, which acceptance evidence cites. */
  fileId?: string;
  /** `file` Work only — size in bytes. */
  fileSize?: number;
  identifier: string | null;
  /** `file` Work only — MIME type. */
  mimeType?: string;
  /** The task node that produced it — the goal-level list has no other owner. */
  nodeId: string;
  /**
   * How the node relates to the version: `produced` it, or took it as `input`.
   * One version can be linked to several nodes; its producer is the one that
   * owns it on a goal-level list.
   */
  relation?: GoalNodeWorkVersionRelation;
  /** Canonical resource identity; the document id an in-app link addresses. */
  resourceId: string | null;
  title: string | null;
  type: WorkType;
  url: string | null;
  workId: string;
  workVersionId: string;
}

/**
 * What a decision node asks of the person.
 *
 * - `machine`       — the setup is broken or the automatic retries ran out; fix it and retry.
 * - `clarification` — the planner needs an answer before it can plan.
 * - `judgment`      — a call about the work itself.
 */
export type GoalDecisionCategory = 'clarification' | 'judgment' | 'machine';

/**
 * Read off the coordinator's fixed node titles, the same contract the server
 * uses to recognise its clarification gate.
 */
export const decisionCategoryOf = (
  node: Pick<GoalGraphNode, 'kind' | 'title'>,
): GoalDecisionCategory | undefined => {
  if (node.kind !== 'decision') return undefined;
  if (node.title === GOAL_MACHINE_GATE_TITLE) return 'machine';
  if (node.title === GOAL_CLARIFICATION_TITLE) return 'clarification';
  return 'judgment';
};

export interface GoalNodeView {
  /** This task's own verification, when it has been dispatched. */
  acceptance?: GoalNodeAcceptance;
  /** Problems this finding was linked to with a `supports` edge. */
  answers: GoalGraphNode[];
  /**
   * The Task's run is parked on a tool approval nobody has answered. Its lease is
   * alive and its node `active`, so without this it reads as running.
   */
  approvalWait?: {
    agentId?: string;
    label: string;
    messageId: string;
    overdue: boolean;
    since: Date;
    topicId: string;
  };
  /** Deliverables this node produced, newest first. */
  artifacts: GoalArtifactView[];
  /** Agent the dispatched Task is assigned to — who is doing the work. */
  assigneeAgentId?: string;
  attempts: GoalAttempt[];
  /** Unresolved `depends_on` targets — why this node cannot start. */
  blockers: GoalGraphNode[];
  /**
   * Why a rejected / retired node was given up: the reason on its closing
   * event, else the last note recorded before it. Read off the trail directly
   * so a node closed without ever starting an attempt still says why.
   */
  closedReason?: string;
  /** Pending user decision opened on this node. */
  decision?: GoalGraphDecision;
  /** Decision nodes only: what the decision asks of the person. */
  decisionCategory?: GoalDecisionCategory;
  dependsOn: string[];
  /** Findings produced by this Task. */
  findings: GoalGraphNode[];
  /** Decision only: the Task this gate was opened for — its ledger is the case. */
  gateSubjectId?: string;
  /**
   * Still `active` on a goal that has ended (achieved / canceled / failed).
   * Closing a goal interrupts its runs but leaves the node where it was so a
   * reopen can pick it up, so the row must not keep claiming it is running.
   */
  halted?: boolean;
  /** Latest liveness signal: node row update or the run operation's lease heartbeat. */
  heartbeatAt: Date;
  /** Decisions on this node a human already resolved. */
  humanTouches: GoalGraphDecision[];
  /**
   * Active for longer than the lease window with no heartbeat — the coordinator
   * would reclaim it. Never set while the Task waits out a usage window.
   */
  isStale: boolean;
  /** Delivered and waiting for its Acceptance judgment to settle. */
  isVerifying: boolean;
  node: GoalGraphNode;
  /** The Task that produced this finding. */
  producedBy?: GoalGraphNode;
  /**
   * When the coordinator retries a Task a usage window refused. The Task is
   * held on purpose, so it is neither running nor stalled.
   */
  quotaRetryAt?: Date;
  /** Stable 1-based number over task nodes in graph creation order. */
  seq?: number;
  /** When the current attempt started, for the running clock. */
  startedAt?: Date;
}

/**
 * Whether a Task node is in trouble — lost its heartbeat, or its latest attempt
 * failed / was rejected.
 *
 * A healthy Task opens on its result surface: the delivery is the thing to read
 * and the implementation metadata stays one step deeper. A broken one inverts
 * that — there is no result worth reviewing, and the question is what the run
 * actually did — so it opens the original Task instead.
 */
export const isTroubledTaskNode = (view: GoalNodeView): boolean => {
  if (view.node.kind !== 'task') return false;
  if (view.isStale) return true;
  if (view.node.status === 'rejected') return true;
  return view.attempts.at(-1)?.outcome === 'failed';
};

/**
 * Whether a Task node has a delivery worth opening the result surface on: it
 * settled successfully, or it delivered and its Acceptance is being judged.
 * A Task that is still running (or was never dispatched) has no result yet —
 * opening the result panel there shows an empty shell, so those open the
 * original Task detail, where progress and configuration live.
 */
export const hasReviewableResult = (view: GoalNodeView): boolean => {
  if (view.node.kind !== 'task') return false;
  if (isTroubledTaskNode(view)) return false;
  return view.node.status === 'resolved' || view.isVerifying;
};

/**
 * Whether a node reads as "running" on the map — the animated ring, the chip
 * and the elapsed clock all hang off this.
 *
 * A question is excluded: an open question is not work in flight, its state is
 * whether it has an answer yet, and the card already says that. A "Running"
 * chip on a question that nobody is working promises activity that isn't there.
 */
export const isRunningNode = (view: GoalNodeView): boolean => {
  if (view.node.kind === 'problem') return false;
  return (
    view.node.status === 'active' &&
    !view.isStale &&
    !view.halted &&
    !view.quotaRetryAt &&
    !view.approvalWait
  );
};

/** A goal in one of these states runs nothing, whatever its nodes still say. */
const CLOSED_GOAL_STATUSES = new Set<string>(['achieved', 'canceled', 'failed']);
/** Ended by a person or by success: `GoalService.decide` refuses gates until a reopen. */
const GOAL_ENDED_STATUSES = new Set<string>(['achieved', 'canceled']);

export type FrontierItemKind =
  'gate' | 'stale' | 'approval' | 'quota' | 'verifying' | 'running' | 'ready' | 'done';

export interface FrontierItem {
  key: string;
  kind: FrontierItemKind;
  /** 0 = needs you, 1 = running, 2 = ready, -1 = recently finished. */
  rank: number;
  view: GoalNodeView;
}

export interface GoalGraphView {
  /** Every node the frontier can move now, excluding the fading done rows. */
  advanceable: number;
  /**
   * Every deliverable the goal has produced, newest first — the goal-level
   * answer to "what came out of this", which no single node can give.
   */
  artifacts: GoalArtifactView[];
  blocked: GoalNodeView[];
  byId: Record<string, GoalNodeView>;
  decisions: GoalGraphDecision[];
  edges: GoalGraphEdge[];
  findings: GoalNodeView[];
  frontier: FrontierItem[];
  goal: GoalItem;
  needsYou: number;
  /** Views in graph creation order. */
  nodes: GoalNodeView[];
  /** The wrap-up report, once the Goal-level acceptance has ended. */
  report?: GoalReportState;
  /** Runs and dollars spent so far; absent on write-path snapshots. */
  spend?: GoalSpend;
}

const leaseTimeoutMs = (goal: GoalItem) =>
  goal.config?.recovery?.operationLeaseTimeoutMs ?? DEFAULT_LEASE_TIMEOUT_MS;

/**
 * Attempt ledger from the audit trail.
 *
 * Only `activated` opens an attempt, and only a *boundary* closes it: the next
 * `activated` (the coordinator started another attempt, so this one did not
 * succeed) or a terminal lifecycle event. `updated` is deliberately not a
 * boundary — the model writes it for bookkeeping too ("Attached Work version
 * …"), so treating it as an outcome ends every attempt one event too early and
 * leaves a live attempt looking finished. Its reason is still the best
 * description of why an attempt ended, so the last one before the boundary is
 * carried onto the attempt.
 *
 * There is no cost or duration per attempt anywhere, so neither is reported.
 */
const buildAttempts = (node: GoalGraphNode, events: GoalGraphEvent[]): GoalAttempt[] => {
  const own = events.filter((e) => e.entityType === 'node' && e.entityId === node.id);
  const attempts: GoalAttempt[] = [];
  let pendingReason: string | undefined;

  const close = (
    outcome: Exclude<GoalAttemptOutcome, 'running'>,
    event: GoalGraphEvent,
    reason?: string,
  ) => {
    const open = attempts.at(-1);
    if (!open || open.outcome !== 'running') return;
    open.endedAt = event.createdAt;
    open.outcome = outcome;
    open.reason = reason;
    open.taskId = open.taskId ?? event.taskId ?? undefined;
  };

  for (const event of own) {
    switch (event.eventType) {
      case 'activated': {
        // A new attempt starting means the previous one did not deliver. Its
        // reason is the last `updated` note, not this event's — that one is the
        // instruction the human attached to the *new* attempt.
        close('failed', event, pendingReason);
        attempts.push({
          index: attempts.length + 1,
          outcome: 'running',
          startedAt: event.createdAt,
          taskId: event.taskId ?? undefined,
        });
        pendingReason = event.reason ?? undefined;
        break;
      }
      case 'rejected':
      case 'retired': {
        close('retired', event, event.reason ?? pendingReason);
        break;
      }
      case 'resolved': {
        close('passed', event, event.reason ?? pendingReason);
        break;
      }
      case 'updated': {
        if (event.reason) pendingReason = event.reason;
        break;
      }
      default: {
        break;
      }
    }
  }

  // A Task parked at a decision gate leaves its last attempt open: the gate is
  // written as `updated`, which is not a boundary. Only an `active` node is
  // still trying, so close the attempt against the node's own state.
  const open = attempts.at(-1);
  if (open?.outcome === 'running' && node.status !== 'active') {
    open.endedAt = node.updatedAt;
    open.outcome = node.status === 'resolved' ? 'passed' : 'failed';
    open.reason = pendingReason;
  }

  return attempts;
};

const closedReasonOf = (node: GoalGraphNode, events: GoalGraphEvent[]): string | undefined => {
  if (node.status !== 'rejected' && node.status !== 'retired') return undefined;
  const own = events.filter(
    (e) => e.entityType === 'node' && e.entityId === node.id && !!e.reason?.trim(),
  );
  const closing = own.findLast((e) => e.eventType === 'rejected' || e.eventType === 'retired');
  return (closing ?? own.findLast((e) => e.eventType === 'updated'))?.reason?.trim();
};

export const buildGoalGraphView = (
  snapshot: GoalGraphSnapshot,
  now: number = Date.now(),
): GoalGraphView => {
  const {
    acceptances,
    approvalWaits,
    assignees,
    decisions,
    deliveredAt,
    edges,
    events,
    goal,
    nodes,
    quotaRetryAt: quotaRetryAtByNode,
    report,
    runHeartbeats,
    spend,
    workVersions,
  } = snapshot;
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const lease = leaseTimeoutMs(goal);
  const goalClosed = CLOSED_GOAL_STATUSES.has(goal.status);

  const dependsOn = new Map<string, string[]>();
  const producesByTask = new Map<string, GoalGraphNode[]>();
  const gateSubject = new Map<string, string>();
  const producedByFinding = new Map<string, GoalGraphNode>();
  const supportsByFinding = new Map<string, GoalGraphNode[]>();
  for (const edge of edges) {
    const source = nodeById.get(edge.sourceNodeId);
    const target = nodeById.get(edge.targetNodeId);
    if (!source || !target) continue;
    if (edge.kind === 'depends_on')
      dependsOn.set(source.id, [...(dependsOn.get(source.id) ?? []), target.id]);
    if (edge.kind === 'produces') {
      producesByTask.set(source.id, [...(producesByTask.get(source.id) ?? []), target]);
      producedByFinding.set(target.id, source);
    }
    // The coordinator links the failed Task to the gate it opened with `leads_to`.
    if (edge.kind === 'leads_to' && target.kind === 'decision')
      gateSubject.set(target.id, source.id);
    if (edge.kind === 'supports')
      supportsByFinding.set(source.id, [...(supportsByFinding.get(source.id) ?? []), target]);
  }

  // Only Works that were named by the read-time join can be shown, and the
  // responsible task's own `task` Work is execution bookkeeping rather than a
  // deliverable — it would otherwise head every task's list with itself. The
  // wrap-up `goal_report` describes the result rather than being part of it;
  // the page reads it from `report`, never as a deliverable.
  const artifactsByNode = new Map<string, GoalArtifactView[]>();
  for (const link of workVersions) {
    if (!link.work || link.work.type === 'task' || link.work.type === 'goal_report') continue;
    const artifact: GoalArtifactView = {
      createdAt: link.createdAt,
      identifier: link.work.identifier,
      nodeId: link.nodeId,
      relation: link.relation,
      resourceId: link.work.resourceId,
      title: link.work.title,
      type: link.work.type,
      // A file Work carries its target in the version metadata, not `url`.
      url: link.work.url ?? link.work.fileUrl ?? null,
      workId: link.work.workId,
      workVersionId: link.workVersionId,
      ...(link.work.agentDocumentId ? { agentDocumentId: link.work.agentDocumentId } : {}),
      ...(link.work.fileId ? { fileId: link.work.fileId } : {}),
      ...(link.work.fileSize !== undefined ? { fileSize: link.work.fileSize } : {}),
      ...(link.work.mimeType ? { mimeType: link.work.mimeType } : {}),
    };
    artifactsByNode.set(link.nodeId, [...(artifactsByNode.get(link.nodeId) ?? []), artifact]);
  }
  for (const list of artifactsByNode.values())
    list.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  const decisionsByNode = new Map<string, GoalGraphDecision[]>();
  for (const decision of decisions)
    decisionsByNode.set(decision.nodeId, [
      ...(decisionsByNode.get(decision.nodeId) ?? []),
      decision,
    ]);

  let seq = 0;
  let experimentSeq = 0;
  const views: GoalNodeView[] = nodes.map((node) => {
    const members =
      node.kind === 'experiment' ? experimentMembers(snapshot, node.id) : new Set<string>();
    const nodeDecisions = decisionsByNode.get(node.id) ?? [];
    const attempts = buildAttempts(node, events);
    const closedReason = closedReasonOf(node, events);
    const open = attempts.at(-1);
    const halted = goalClosed && node.kind === 'task' && node.status === 'active';
    const live = node.status === 'active' && !goalClosed;
    // The goal ended under this attempt: it was interrupted, not still going.
    if (halted && open?.outcome === 'running') {
      open.endedAt = goal.updatedAt;
      open.outcome = 'retired';
    }
    const isRunningAttempt = live && open?.outcome === 'running';
    // Liveness = the newer of the node row (moves on observations / status
    // changes) and the run operation's lease heartbeat (refreshed ~90s while
    // the agent works). Judging from the node row alone flags any long quiet
    // stretch — a big tool call, the verify stage — as lost while the
    // coordinator's reclaim path still sees a healthy lease.
    const heartbeatAt = new Date(
      Math.max(node.updatedAt.getTime(), runHeartbeats?.[node.id]?.getTime() ?? 0),
    );
    // A delivered run contributes no heartbeat — its topic is `completed`, not
    // running — so liveness alone would call the verification window lost. That
    // window is where the goal is most informative, and it lasted up to an hour
    // showing a failure-coloured "lost" badge.
    const delivered = deliveredAt?.[node.id];
    // Two independent signals say a delivery is being judged: the coordinator's
    // own settle window, and the acceptance row's status. They must not be read
    // separately — a graph whose delivery timestamp had aged past the window
    // while its acceptance still said `verifying` rendered a red "lost" badge
    // next to a "verifying" chip on the same row, which cannot both be true.
    const acceptanceVerifying =
      acceptances?.[node.id]?.status === 'verifying' ||
      acceptances?.[node.id]?.status === 'repairing';
    const isVerifying =
      node.kind === 'task' &&
      live &&
      (acceptanceVerifying || (!!delivered && now - delivered.getTime() <= VERIFY_SETTLE_GRACE_MS));
    // A usage window refused the run and the coordinator holds the Task until it
    // reopens. Its run has ended, so the heartbeat ages past the lease while
    // nothing is wrong — read as lost, it showed a failure badge on a Task that
    // resumes by itself.
    const approval = approvalWaits?.[node.id];
    const approvalWait =
      node.kind === 'task' && live && !isVerifying && approval
        ? {
            ...approval,
            overdue: now - new Date(approval.since).getTime() >= APPROVAL_WAIT_ESCALATION_MS,
            since: new Date(approval.since),
          }
        : undefined;
    const quotaRetry = quotaRetryAtByNode?.[node.id];
    const quotaRetryAt =
      node.kind === 'task' && live && !isVerifying && quotaRetry ? new Date(quotaRetry) : undefined;

    return {
      answers: supportsByFinding.get(node.id) ?? [],
      artifacts:
        node.kind === 'experiment'
          ? [...members].flatMap((id) => artifactsByNode.get(id) ?? [])
          : (artifactsByNode.get(node.id) ?? []),
      ...(approvalWait ? { approvalWait } : {}),
      ...(acceptances?.[node.id] ? { acceptance: nodeAcceptance(node, acceptances[node.id]) } : {}),
      ...(assignees?.[node.id] ? { assigneeAgentId: assignees[node.id] } : {}),
      attempts,
      ...(closedReason ? { closedReason } : {}),
      blockers: (dependsOn.get(node.id) ?? [])
        .map((id) => nodeById.get(id))
        .filter((dep): dep is GoalGraphNode => !!dep && !TERMINAL_NODE_STATUSES.has(dep.status)),
      decision: nodeDecisions.find((d) => d.status === 'pending'),
      ...(node.kind === 'decision' ? { decisionCategory: decisionCategoryOf(node) } : {}),
      dependsOn: dependsOn.get(node.id) ?? [],
      findings:
        node.kind === 'experiment'
          ? nodes.filter((item) => members.has(item.id) && item.kind === 'finding')
          : (producesByTask.get(node.id) ?? []),
      gateSubjectId: gateSubject.get(node.id),
      heartbeatAt,
      humanTouches: nodeDecisions.filter((d) => d.status === 'resolved' && !!d.resolvedByUserId),
      isStale:
        node.kind === 'task' &&
        live &&
        !isVerifying &&
        !quotaRetryAt &&
        !approvalWait &&
        now - heartbeatAt.getTime() > lease,
      isVerifying,
      ...(halted ? { halted } : {}),
      node,
      producedBy: producedByFinding.get(node.id),
      ...(quotaRetryAt ? { quotaRetryAt } : {}),
      seq: node.kind === 'experiment' ? ++experimentSeq : node.kind === 'task' ? ++seq : undefined,
      startedAt: isRunningAttempt ? open.startedAt : undefined,
    };
  });
  const byId = Object.fromEntries(views.map((view) => [view.node.id, view]));

  // The coordinator's own frontier rule (GoalService.tick): a Task whose
  // `depends_on` targets are all resolved. Blocked Tasks fold instead of listing.
  const frontier: FrontierItem[] = [];
  const blocked: GoalNodeView[] = [];
  for (const view of views) {
    const { node } = view;
    if (node.kind === 'decision' && node.status === 'waiting' && view.decision) {
      // An ended goal refuses answers until it is reopened, so its gates are
      // not something the reader can act on.
      if (!GOAL_ENDED_STATUSES.has(goal.status))
        frontier.push({ key: node.id, kind: 'gate', rank: 0, view });
      continue;
    }
    if (node.kind !== 'task') continue;
    if (node.status === 'active') {
      // Stopped by the goal ending: nothing can advance it until a reopen.
      if (goalClosed) continue;
      frontier.push({
        key: node.id,
        kind: view.isStale
          ? 'stale'
          : view.approvalWait
            ? 'approval'
            : view.quotaRetryAt
              ? 'quota'
              : view.isVerifying
                ? 'verifying'
                : 'running',
        rank: view.isStale || view.approvalWait ? 0 : 1,
        view,
      });
      continue;
    }
    if (TERMINAL_NODE_STATUSES.has(node.status) || node.status === 'waiting') continue;
    if (view.blockers.length > 0) blocked.push(view);
    else frontier.push({ key: node.id, kind: 'ready', rank: 2, view });
  }

  const done = views
    .filter((view) => view.node.kind === 'task' && TERMINAL_NODE_STATUSES.has(view.node.status))
    // Recency picks WHICH finished rows stay visible…
    .sort((a, b) => resolvedTime(b.node) - resolvedTime(a.node))
    .slice(0, RECENT_DONE)
    // …but the list displays them in the stable task numbering (#1, #2, …) —
    // "most recently finished first" reads as the sequence having changed.
    .sort(
      (a, b) =>
        (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER) ||
        resolvedTime(a.node) - resolvedTime(b.node),
    )
    .map((view) => ({ key: `done:${view.node.id}`, kind: 'done' as const, rank: -1, view }));

  frontier.sort((a, b) => a.rank - b.rank || b.view.node.priority - a.view.node.priority);

  return {
    advanceable: frontier.length,
    artifacts: [...artifactsByNode.values()]
      .flat()
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    blocked,
    byId,
    decisions,
    edges,
    findings: views.filter((view) => view.node.kind === 'finding'),
    frontier: [...done, ...frontier],
    goal,
    // A stalled Task leads the list, but the coordinator restarts it on its own:
    // only a gate or a run parked on an approval actually waits on the person.
    needsYou: frontier.filter((item) => item.kind === 'gate' || item.kind === 'approval').length,
    nodes: views,
    report,
    spend,
  };
};

/**
 * The same graph narrowed to a set of nodes: edges, frontier and blocked rows
 * keep only what stays inside. `edges` overrides the edge set for a host that
 * already projected its own (the experiment scope).
 */
export const scopeGraphView = (
  graph: GoalGraphView,
  nodeIds: ReadonlySet<string>,
  edges?: GoalGraphEdge[],
): GoalGraphView => ({
  ...graph,
  blocked: graph.blocked.filter((view) => nodeIds.has(view.node.id)),
  edges:
    edges ??
    graph.edges.filter((edge) => nodeIds.has(edge.sourceNodeId) && nodeIds.has(edge.targetNodeId)),
  frontier: graph.frontier.filter((item) => nodeIds.has(item.view.node.id)),
  nodes: graph.nodes.filter((view) => nodeIds.has(view.node.id)),
});

const resolvedTime = (node: GoalGraphNode) =>
  (node.resolvedAt ?? node.updatedAt ?? node.createdAt).getTime();
