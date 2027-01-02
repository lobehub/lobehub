import type { GoalReportDispatch, GoalReportState } from './goalReport';
import type { GoalRolloutPolicy, GoalRolloutState } from './goalRollout';
import type { InitialGoalOverviewContext } from './stepContext';
import type { AcceptanceStatus, VerifyCheckTally } from './verify';
import type { WorkResourceType, WorkType } from './work';

// ============================================
// Goal — independent target entity (`goals` table)
// ============================================

/**
 * Goal lifecycle states. Unlike `tasks`, whose status is about execution, a
 * goal's status is about the whole acceptance loop — including human review
 * (`review`) and the terminal `achieved` outcome.
 *
 * Kept in sync with `goalStatuses` in `@lobechat/const/goal` (type-tested
 * there), mirroring the AcceptanceStatus convention.
 */
export type GoalStatus =
  | 'draft'
  | 'planning'
  | 'running'
  | 'verifying'
  | 'review'
  | 'paused'
  | 'achieved'
  | 'failed'
  | 'canceled';

/**
 * The execution carrier a goal is optionally bound to. Goals are standalone
 * today: the Goal Graph owns execution and dispatches its own Tasks, so
 * nothing binds a goal to a single carrier row. The column stays because
 * existing rows still carry the earlier `task` value.
 */
export type GoalSubjectType = 'task' | 'topic' | 'standalone';

/**
 * Who in a team workspace can see a goal. Mirrors agent / task visibility:
 * 'public' goals are visible to every member, 'private' ones only to their
 * creator. Personal-mode goals are implicitly private and ignore it.
 */
export const GOAL_VISIBILITIES = ['private', 'public'] as const;
export type GoalVisibility = (typeof GOAL_VISIBILITIES)[number];

/** Automatic recovery policy for Goal Graph Tasks. */
export interface GoalRecoveryPolicy {
  /** Maximum execution attempts for one Task before escalating to a decision gate. */
  maxAttemptsPerTask?: number;
  /** Per-operation agent step limit. Null/undefined leaves the runtime uncapped. */
  maxStepsPerRun?: number | null;
  /** Time without a durable runtime lease refresh before a running Task is reclaimed. */
  operationLeaseTimeoutMs?: number;
}

/**
 * Calendar-time bounds for a long-horizon goal. Lives on the JSONB `config`
 * column deliberately: attempts, rounds and dollars measure one agent run,
 * but a goal that runs for months also needs "stop trying by this date" as a
 * first-class budget unit, and that needs no schema of its own.
 */
export interface GoalSchedulePolicy {
  /**
   * ISO-8601 instant. Past it the coordinator stops dispatching new Tasks and
   * pauses the goal — the temporal twin of `budget_exhausted`.
   */
  deadline?: string | null;
}

/**
 * The goal's structured acceptance standard. The drafted criteria persist as
 * `verify_criteria` rows (viewable and editable on the goal page); this block
 * records their ids so the terminal Goal-acceptance Task verifies against
 * exactly these checks instead of re-deriving them from the requirement prose.
 */
/** Comparison a measured value must satisfy. */
export type GoalMetricComparison = 'gte' | 'lte' | 'gt' | 'lt' | 'eq';

/**
 * A numeric acceptance clause: "this series must read at least this much".
 *
 * The counterpart to a delivery contract judged by a verifier — "followers >=
 * 1,000,000" is not a document someone reads, it is a number that gets
 * measured. `key` addresses a series on the goal itself (subjectType `goal`,
 * subjectId the goal id), so a criterion needs no id of its own and survives
 * the series being re-created.
 */
export interface GoalMetricCriterion {
  /** Metric series key on this goal, e.g. 'twitter.followers'. */
  key: string;
  /** Defaults to `gte` — the "reach this number" case. */
  op?: GoalMetricComparison;
  target: number;
  /** Human-facing name shown on tracking surfaces; the key stays the address. */
  title?: string;
}

/**
 * Upper bound on declared numeric clauses. Every clause is read on each
 * terminal tick, and an unbounded list would let one goal's acceptance payload
 * pace the coordinator (and its database pool) for everyone else.
 */
export const MAX_GOAL_METRIC_CRITERIA = 20;

export interface GoalAcceptancePolicy {
  criteriaIds?: string[];
  /**
   * Measured clauses that gate acceptance. Every one must hold before the
   * Goal-level delivery acceptance is even attempted: an unmet number is not
   * something a verifier can talk its way past, and running the acceptance
   * agent against it would only spend tokens to restate the gap.
   */
  metrics?: GoalMetricCriterion[];
}

/**
 * Who a goal's current pause belongs to, recorded whenever one is taken.
 *
 * Runtime bookkeeping rather than policy: without it, an event that clears the
 * coordinator's reason cannot tell a park it owns from a pause a person chose,
 * and would restart a goal somebody deliberately stopped. A person's claim is
 * stored explicitly rather than as the absence of a marker, because pausing an
 * already-paused goal is a no-op that leaves no other trace of who asked.
 */
export type GoalPauseReason =
  | 'measured_acceptance'
  | 'exploration_limit'
  /** The planner asked for a correction after its allowance was already spent. */
  | 'exploration_revision_limit'
  /** A repeated batch hit a pattern break and is waiting on a person's choice. */
  | 'pattern_break'
  /** A repeated batch passed its gate and is waiting on a person to approve the release. */
  | 'release_review'
  | 'user';

export interface GoalExplorationDecision {
  /**
   * `expand` opens a sibling experiment for a new question; `revise` corrects the
   * protocol of an experiment that already ran, so a flawed instrument is fixed in
   * place instead of being inherited by another sibling.
   */
  action: 'expand' | 'revise' | 'verify';
  instruction: string;
  parentNodeId: string;
  reason: string;
  title: string;
}

/** Opt-in, bounded graph exploration. Runtime checkpoint is coordinator-owned. */
export interface GoalExplorationConfig {
  checkpoint?: {
    token: string;
    snapshot: string;
    expiresAt: string;
    readyForAcceptance?: boolean;
    reviewedNodeIds?: string[];
  };
  instruction: string;
  maxExperiments: number;
}

/**
 * Recovery supervision. It cannot grant new permissions or expand budgets.
 *
 * Every newly created Goal carries this with `enabled: true` — the server writes
 * it at creation and rejecting the opposite is what makes "no Goal without a
 * supervisor" hold. `enabled` is kept (rather than dropped) because Goals created
 * before supervision became mandatory still read it to decide whether the
 * supervisor runs.
 */
export interface GoalSupervisionPolicy {
  enabled: boolean;
  /** Bounded incident ledger and paid diagnostic runs per Goal (default 10, maximum 100). */
  maxIncidents?: number;
}

export interface GoalSupervisionIncident {
  createdAt: string;
  eligible: boolean;
  failedOperationId: string;
  id: string;
  /** Server-recorded tool inspections and recovery request for this incident. */
  inspected?: { goal?: boolean; task?: boolean; artifactVersionIds?: string[] };
  nodeId: string;
  reason: string;
  recoveryInstruction?: string;
  recoveryOperationId?: string;
  resolution?: {
    action: 'retry' | 'escalate';
    instruction: string;
    reason: string;
    toolCallId: string;
  };
  resolvedAt?: string;
  status: 'diagnosing' | 'retrying' | 'recovered' | 'escalated' | 'unsuccessful' | 'human_resumed';
  supervisorOperationId?: string;
  taskId: string;
  /**
   * Status the Task held when this incident opened. A diagnosis runs for minutes, so
   * the recovery claims against this rather than a later read: anything a person did
   * in between must win, not be swapped back into work.
   */
  taskStatus?: string;
}

/** Server-owned state; never accepted as client configuration. */
export interface GoalSupervisionState {
  agentId: string;
  incidents: GoalSupervisionIncident[];
  revision: number;
  topicId: string;
}

export interface GoalSupervisionSummary {
  effectiveRecoveries: number;
  /** Null when no eligible interruption has been observed. */
  effectiveRecoveryRate: number | null;
  eligibleInterruptions: number;
  escalated: number;
  interruptions: number;
  pendingRecoveries: number;
}

export const summarizeGoalSupervision = (state?: GoalSupervisionState): GoalSupervisionSummary => {
  const incidents = state?.incidents ?? [];
  const eligibleInterruptions = incidents.filter((item) => item.eligible).length;
  const effectiveRecoveries = incidents.filter(
    (item) => item.eligible && item.status === 'recovered',
  ).length;
  return {
    effectiveRecoveries,
    effectiveRecoveryRate: eligibleInterruptions
      ? effectiveRecoveries / eligibleInterruptions
      : null,
    eligibleInterruptions,
    escalated: incidents.filter((item) => item.status === 'escalated').length,
    interruptions: incidents.length,
    pendingRecoveries: incidents.filter((item) => ['diagnosing', 'retrying'].includes(item.status))
      .length,
  };
};

/**
 * A CLI-capable agent owns planning; the coordinator owns execution and acceptance.
 * The planning agent is the goal's own `agentId` — the policy carries no identity.
 */
export interface GoalManagerPolicy {
  instruction?: string;
  maxTurns?: number;
  /**
   * Set when the coordinator opened this policy to hand its planning over; the
   * token lets a hand-over that could not start remove its own policy and
   * nothing a person set meanwhile.
   */
  openedForHandoff?: string;
}

/** Bounded wait on time or one correlated external result. */
export interface GoalManagerWait {
  /**
   * When the currently scheduled wake check fires. Ticks before this moment
   * leave the queue alone, so polling a wait does not enqueue duplicate wakes.
   */
  armedUntil?: string;
  event?: { key: string; type: string };
  /** Fallback check even when an external event is lost. */
  until: string;
  wake?: {
    at: string;
    /** `owner`: the person wrote to the Goal or edited its requirement while it waited. */
    cause: 'event' | 'owner' | 'timer';
    eventId?: string;
    reference?: string;
    summary?: string;
  };
}

/** A question the main Agent escalates to the owner, with the answers it proposes. */
export interface GoalManagerAsk {
  /**
   * When an unanswered question stops being worth answering (a quoted price, a
   * limited slot). Past it the question is withdrawn and the main Agent plans
   * again from current evidence. Without it the question waits for its answer.
   */
  expiresAt?: string;
  options: GoalDecisionOption[];
  question: string;
  recommendedOptionId?: string;
}

/** Server-owned dispatch receipt, retained across backend restarts. */
export interface GoalManagerState {
  /**
   * The turn was not dispatched by the manager: it is the conversation run that
   * created the goal (`/goal` → `lh goal create --conversation`), adopted as the
   * first planning turn. The turn is keyed by `operationId` instead of the
   * server-minted `msg_goal_manager_<token>` source message.
   */
  adopted?: boolean;
  /**
   * The conversation run adopted as the first planning turn, kept on every later
   * receipt. `adopted` / `operationId` describe the current turn and are replaced
   * when the next one starts; without this the first run's spend would drop out
   * of the goal's management usage and budget.
   */
  adoptedOperationId?: string;
  consumed?: boolean;
  /**
   * Set when the dispatch for this turn was refused its topic reservation — the
   * one failure raised before anything of the run is written — so no run exists
   * and none can start. Decided from the error itself, never from rows the
   * owner can edit.
   */
  dispatchNeverStarted?: boolean;
  /**
   * Set when this turn's `execAgent` call failed and returned without an
   * operation id. Unlike `dispatchNeverStarted` it does not prove no run exists,
   * but the call is over, so no late operation id can still be recorded; an
   * owner closing the Goal may settle the turn once it is past the turn timeout.
   */
  dispatchReturnedWithoutRun?: boolean;
  /**
   * Consecutive turns that ended in an error without committing a plan. Reset by
   * a turn that commits a plan or ends without an error. Reaching the limit
   * pauses the Goal on the last error instead of re-dispatching an Agent that
   * keeps failing the same way.
   */
  failedTurns?: number;
  /**
   * The device the last turn could not reach, when it failed as unavailable.
   * Seeing it online again ends the `retryAfter` wait early.
   */
  offlineDevice?: { deviceId: string; userId: string; workspaceId?: string };
  /**
   * Consecutive turns that never reached their device. They are not charged to
   * the turn budget and follow the Task offline retry schedule instead.
   */
  offlineTurns?: number;
  operationId?: string;
  /**
   * Management conversations this Goal planned in before a handoff moved it to
   * another agent's topic. `topicId` always points at the current agent's
   * conversation; the earlier ones are kept here so the turns already spent in
   * them keep counting toward the Goal's management usage and budget.
   */
  previousTopicIds?: string[];
  /**
   * The problem this turn was invited to take over, when the coordinator handed
   * one over instead of opening a human gate. Its presence is what separates a
   * takeover turn from ordinary planning: an `escalate` from a takeover turn puts
   * the gate back rather than pausing the Goal, and the same problem is not handed
   * over twice.
   */
  problem?: string;
  /**
   * What kind of problem was handed over. `rollout_release`: a batch gate passed
   * and the main Agent decides whether the next wave goes out (`release`) or a
   * person approves it (`escalate`); no other answer applies to it.
   * `rollout_revise`: the owner sent the batch plan back and the main Agent
   * rewrites it (`revise_plan`). `rollout_distill`: a round's probes settled
   * and the main Agent rewrites the plan from what they ran into
   * (`revise_plan`) before the gate judges them.
   */
  problemKind?: 'rollout_distill' | 'rollout_release' | 'rollout_revise';
  /** The blocked task that problem belongs to, so accepting a plan that replaces
   *  it can retire exactly that node without parsing the key. */
  problemTaskId?: string;
  /**
   * The main Agent's own open question (not a coordinator gate), so it can be
   * withdrawn when it expires or the owner writes something else instead.
   */
  question?: { decisionId: string; expiresAt?: string };
  readyForAcceptance?: boolean;
  replanReason?: string;
  /**
   * Earliest time the next turn may be dispatched after one failed without a
   * plan: the provider's quota reset when the error carries one, otherwise an
   * exponential backoff. Without it a failing Agent was re-dispatched on every
   * tick and spent the whole turn budget in minutes.
   */
  retryAfter?: string;
  reviewSnapshot?: string;
  snapshot: string;
  startedAt: string;
  /**
   * `start` settled this turn with the draft's arrangement rather than a plan
   * the agent submitted, so a later `lh goal plan` on it is refused, not
   * reported as a duplicate of a plan that was never written.
   */
  startedFromDraft?: boolean;
  submitted?: {
    action: 'tasks' | 'verify' | 'retry' | 'escalate' | 'wait' | 'release' | 'revise_plan';
    /**
     * The question an `escalate` puts to the owner, with the answers it offers.
     * Without it the gate could only ask "retry or retire?" while the real
     * question sat unanswerable in the reason text.
     */
    ask?: GoalManagerAsk;
    reason: string;
    taskId?: string;
  };
  token: string;
  topicId: string;
  turns: number;
  /**
   * Where counting toward the default turn limit last restarted: `turns` is the
   * total by then. A Goal that keeps waiting for evidence restarts it daily, so
   * months of watching are not stopped by a limit meant for a runaway loop.
   */
  turnWindow?: { from: string; turns: number };
  wait?: GoalManagerWait;
}

/**
 * The admission verdict `submit` would reach, plus the facts behind it.
 *
 * Served as `goal.planContext` and rendered by `lh goal state`: a refused
 * `lh goal plan` re-reads it, so the CLI can explain *why* from the server's own
 * predicates. `snapshot` / `review` carry the recorded hashes next to the
 * current ones because a stale plan is exactly the case a client cannot judge on
 * its own — the graph it holds has no manager or review receipt.
 */
export interface GoalPlanContext {
  /**
   * `ok` means nothing refuses this turn — NOT that a new plan would be applied.
   * `code: 'duplicate'` is `ok` because a plan is already recorded and
   * re-submitting returns its receipt unchanged; it must not be rendered as
   * "accepted".
   */
  admission: { code: string; message?: string; ok: boolean };
  budget?: {
    blocked: boolean;
    deadline: string | null;
    maxRounds: number | null;
    maxTotalCost: number | null;
    runs: number;
    totalCost: number;
  };
  goal: { agentId: string | null; pausedBy: GoalPauseReason | null; status: GoalStatus };
  queue?: { pendingDecisions: number; unfinishedTasks: number };
  review: { current?: string; recorded: string | null };
  snapshot: { current?: string; recorded: string | null };
  turn: {
    adopted: boolean;
    consumed: boolean;
    dispatchNeverStarted: boolean;
    failedTurns: number;
    operationId: string | null;
    /** `agent_operations.status` of the run behind this turn, when one exists. */
    opStatus: string | null;
    problem: string | null;
    problemTaskId: string | null;
    retryAfter: string | null;
    startedAt: string;
    submitted: GoalManagerState['submitted'] | null;
    token: string;
    turns: number;
  } | null;
}

/**
 * The owner's 提出修改 on a delivered Goal: rejecting the Goal-level acceptance
 * reopens the Goal, and this is what the rework answers to.
 */
export interface GoalChangeRequest {
  /** The owner's feedback, which also reaches the next attempt's prompt. */
  comment?: string;
  requestedAt: string;
  /** The Goal-level acceptance Task sent back for rework. */
  taskId: string;
}

/**
 * How well the coordinator understands what the user wants, as of the last
 * decomposition. Derived from the concrete unknowns the planner reported rather
 * than a self-rated score: `low` means a question was put to the user,
 * `medium` means the plan proceeds on the listed assumptions, `high` means
 * neither.
 */
export type GoalUnderstandingLevel = 'high' | 'medium' | 'low';

export interface GoalUnderstanding {
  /** What the plan takes as given where the goal did not say; shown for the user to correct. */
  assumptions: string[];
  level: GoalUnderstandingLevel;
  updatedAt: string;
}

/**
 * The score an optimisation goal pushes, and the command that measures it.
 *
 * A Task run grades its working directory with `lh goal evaluate`, which runs
 * `evaluator` there and records the score as one point of the goal's metric
 * series `key`, tagged with the lane (the run's experiment container, or its
 * Task node). The leaderboard is that series grouped by lane.
 */
export interface GoalObjective {
  /** Higher or lower is better. */
  direction: 'max' | 'min';
  /**
   * Shell command run in the Task's working directory. Its output must carry
   * the score: a JSON object with `score` (and optional `valid`, `summary`,
   * `metrics`), a `TOTAL_SCORE <n>` / `score: <n>` line, or a bare number.
   */
  evaluator: string;
  /** Metric series key on this goal. Defaults to `objective`. */
  key?: string;
  /** Seconds before an evaluation is abandoned. Defaults to 1800. */
  timeoutSeconds?: number;
  /** Human-facing name of the score. */
  title?: string;
}

export interface GoalConfig {
  acceptance?: GoalAcceptancePolicy;
  /**
   * The owner's latest request for changes. Kept after the rework lands: the
   * result page reads it as 修改中 only while the Goal is open again.
   */
  changeRequest?: GoalChangeRequest;
  exploration?: GoalExplorationConfig;

  manager?: GoalManagerPolicy;
  managerState?: GoalManagerState;
  /**
   * How many of a goal's Tasks may be in flight at once. Independent Tasks are
   * the common case — four bug fixes that share no code have no reason to run
   * one after another — but an uncapped fan-out would spend the whole budget
   * before the first result came back. Null/undefined uses the default.
   */
  maxConcurrentTasks?: number | null;
  /**
   * The model the goal agent plans with, overriding that agent's own model for
   * planning turns only. Unset means the agent's own model. Always written
   * together with `provider`, and dropped when the goal changes agent.
   */
  model?: string;
  /** The score this goal optimises, when it has one; see {@link GoalObjective}. */
  objective?: GoalObjective;
  /**
   * What the user typed when creating the goal (markdown, attachment links
   * included), before AI drafting rewrote it into `requirement`. Written once
   * at creation; planning never touches it, unlike the problem node text.
   */
  originalInput?: string;
  /** Who the current pause belongs to; cleared when the goal runs again. */
  pausedBy?: GoalPauseReason;
  /** Coordinator-owned lease for initial decomposition; not a user policy. */
  planningCheckpoint?: { expiresAt: string; token: string };
  /** Retained after release to distinguish lease-aware retries from legacy planners. */
  planningProtocol?: 'lease-v1';
  /** Provider of `model`; set and cleared with it. */
  provider?: string;
  /**
   * Coordinator-owned: when the queued wake for a Task waiting on a usage-window
   * reset fires. One wake per Goal, so ticks before the reset do not queue more.
   */
  quotaRetryWakeAt?: string;
  recovery?: GoalRecoveryPolicy;
  /** Coordinator-owned receipt of the latest wrap-up report dispatch. */
  report?: GoalReportDispatch;
  /**
   * Batch rollout, when this goal is one repeated mould. Absent on every goal
   * that is not — which is what keeps the mechanism off the ordinary path.
   */
  rollout?: GoalRolloutPolicy;
  /** Coordinator-owned batch progress; never accepted as client configuration. */
  rolloutState?: GoalRolloutState;
  schedule?: GoalSchedulePolicy;
  supervision?: GoalSupervisionPolicy;
  /** Durable supervisor topic and bounded incident ledger. */
  supervisorState?: GoalSupervisionState;
  /**
   * Coordinator-owned: how long the stalled-goal sweep leaves this goal alone
   * after consecutive sweep advances that changed nothing. Cleared by any other
   * advance; never accepted as client configuration.
   */
  sweepBackoff?: {
    misses: number;
    /** Epoch milliseconds before which the sweep skips this goal. */
    until: number;
  };
  /**
   * Who executes the Tasks the coordinator creates, when that is not the goal's
   * own agent. The goal's `agentId` supervises and plans; this only routes work.
   * Unset means the goal's agent does its own Tasks.
   */
  taskAgentId?: string;
  /**
   * The model the goal's Tasks run on, overriding their executor's own model.
   * Applied to Tasks the coordinator creates and to unfinished ones when set.
   * Written together with `taskProvider`, dropped when the executor changes.
   */
  taskModel?: string;
  /** Provider of `taskModel`; set and cleared with it. */
  taskProvider?: string;
  /** Coordinator-owned; written by decomposition, never by a policy edit. */
  understanding?: GoalUnderstanding;
}

/** Creation accepts planning options, never a runtime receipt. */
export type GoalCreateConfig = Omit<
  GoalConfig,
  'managerState' | 'report' | 'rolloutState' | 'supervisorState' | 'sweepBackoff' | 'understanding'
>;

/**
 * The goal entity as exposed to clients — a mirror of the `goals` table row.
 * Everything execution-specific (rounds run, cost spent, acceptance checks)
 * stays on the carrier and is derived at read time, never denormalized here.
 */
export interface GoalItem {
  agentId: string | null;
  /** Set when the user archives the goal; archived goals are hidden from lists by default. */
  archivedAt?: Date | null;
  completedAt: Date | null;
  config: GoalConfig | null;
  createdAt: Date;
  id: string;
  /** Round budget; null = uncapped. */
  maxRounds: number | null;
  /** Total USD budget across all rounds; null = uncapped. */
  maxTotalCost: number | null;
  projectId: string | null;
  /** "What counts as done" — the acceptance requirement source. */
  requirement: string | null;
  startedAt: Date | null;
  status: GoalStatus;
  subjectId: string | null;
  subjectType: GoalSubjectType | null;
  title: string;
  updatedAt: Date;
  userId: string;
  /** Who in the workspace sees the goal; see {@link GoalVisibility}. */
  visibility: GoalVisibility;
  workspaceId: string | null;
}

// ============================================
// Goal Graph — durable long-horizon reasoning structure
// ============================================

/**
 * Coarse-grained semantic role of a node in a Goal Graph.
 *
 * `batch` is the container for one repeated mould: a set of structurally
 * identical units delivered as a single class (probe → gate → waves) instead of
 * N flat sibling tasks. It is deliberately its own kind rather than a reuse of
 * `experiment`: an experiment is a candidate answer under test, a batch is one
 * reusable transformation applied many times.
 */
export type GoalNodeKind =
  | 'problem'
  | 'experiment'
  | 'task'
  | 'finding'
  | 'decision'
  | 'batch'
  | GoalMarkKind
  /**
   * A batch's recipe revision. Batches before this kind stored it as a `finding`
   * titled `GOAL_BATCH_TEMPLATE_TITLE`; those rows are left as they are and
   * readers accept both.
   */
  | 'template';

/**
 * A mark (trace) one Task leaves for every other Task in the same Goal: what works
 * (`pattern`), a tool it built (`tool`), what not to touch (`hazard`) and what
 * not to try again (`dead_end`). Unlike a `finding` — the outcome a Task
 * delivered, scoped to its experiment — a mark is Goal-wide, written while the
 * work happens (failures included), and handed to every later run. Runs that
 * use one record `confirms` / `refutes` edges, and the node's `confidence` is
 * derived from them.
 */
export type GoalMarkKind = 'pattern' | 'tool' | 'hazard' | 'dead_end';

/** Semantic lifecycle of a node; independent from the execution status of its Task. */
export type GoalNodeStatus =
  'proposed' | 'active' | 'waiting' | 'resolved' | 'rejected' | 'retired';

/** How two Goal Graph nodes are related. */
export type GoalEdgeKind =
  | 'contains'
  | 'answers'
  | 'decomposes'
  | 'depends_on'
  | 'derived_from'
  /**
   * A corrected protocol replacing an earlier one inside the same experiment.
   * Distinct from `derived_from`, which records generic provenance and is writable
   * through the public graph mutation: reusing it would silently reinterpret any
   * hand-authored task provenance as a correction.
   */
  | 'revises'
  | 'investigates'
  | 'produces'
  | 'supports'
  | 'contradicts'
  | 'leads_to'
  /** A run used this mark and it held (`task confirms mark`). */
  | 'confirms'
  /** A run used this mark and it was wrong (`task refutes mark`). */
  | 'refutes';

/** The role an immutable Work version plays for a Goal Graph node. */
export type GoalNodeWorkVersionRelation = 'input' | 'produced' | 'supports' | 'contradicts';

export type GoalDecisionAuthority = 'agent' | 'user' | 'project_role';

export type GoalDecisionStatus = 'pending' | 'resolved' | 'canceled';

/**
 * What answering with an option does to the Task the gate was opened for.
 * Coordinator options carry it implicitly through their fixed ids
 * (`retry` / `retire` / `fail`); options the main Agent writes for its own
 * question name it, so its wording never has to match a reserved id.
 * `retry_after_reset` leaves a Task stopped by a usage limit held until the
 * limit resets; `retry` sends it back now.
 */
export type GoalDecisionOptionEffect = 'retry' | 'retire' | 'retry_after_reset';

export interface GoalDecisionOption {
  /**
   * The unfinished tasks a `retire` effect takes along, because they depend on
   * the retired one. It is what the person confirms: answering is refused when
   * the set changed since. Data, not copy: the reader's client words it.
   */
  alsoRetires?: { nodeId: string; title: string }[];
  /** The consequence of choosing this option, in the words the person reads. */
  description?: string;
  effect?: GoalDecisionOptionEffect;
  id: string;
  label: string;
}

export type GoalEventActorType = 'agent' | 'user' | 'system';

/** `note` is a message the owner left for the main Agent; its text is the event's `reason`. */
export type GoalEventEntityType = 'goal' | 'node' | 'edge' | 'decision' | 'task' | 'note';

/**
 * Who a Goal Graph mutation is recorded as. Defaults to the acting user; the
 * coordinator supplies its own so its moves are separable from a person's.
 */
export interface GoalEventActor {
  id: string;
  type: GoalEventActorType;
}

export type GoalEventType =
  'created' | 'updated' | 'activated' | 'resolved' | 'rejected' | 'retired' | 'linked' | 'unlinked';

export interface GoalGraphNode {
  confidence: string | null;
  createdAt: Date;
  createdByAgentId: string | null;
  createdByUserId: string | null;
  description: string | null;
  goalId: string;
  id: string;
  kind: GoalNodeKind;
  priority: number;
  resolvedAt: Date | null;
  status: GoalNodeStatus;
  taskId: string | null;
  title: string;
  updatedAt: Date;
}

export interface GoalGraphEdge {
  createdAt: Date;
  goalId: string;
  id: string;
  kind: GoalEdgeKind;
  sourceNodeId: string;
  targetNodeId: string;
}

export interface GoalGraphDecision {
  authority: GoalDecisionAuthority;
  canceledAt: Date | null;
  createdAt: Date;
  id: string;
  nodeId: string;
  options: GoalDecisionOption[] | null;
  question: string;
  recommendedOptionId: string | null;
  requestedProjectRole: string | null;
  requestedUserId: string | null;
  resolution: string | null;
  resolvedAt: Date | null;
  resolvedByAgentId: string | null;
  resolvedByUserId: string | null;
  resolvedOptionId: string | null;
  status: GoalDecisionStatus;
  updatedAt: Date;
}

export interface GoalGraphEvent {
  actorId: string | null;
  actorType: GoalEventActorType;
  createdAt: Date;
  entityId: string;
  entityType: GoalEventEntityType;
  eventType: GoalEventType;
  goalId: string;
  id: string;
  operationId: string | null;
  reason: string | null;
  taskId: string | null;
}

export interface GoalGraphWorkVersionLink {
  createdAt: Date;
  id: string;
  nodeId: string;
  relation: GoalNodeWorkVersionRelation;
  /**
   * Display snapshot of the linked Work version, joined at read time so the
   * graph can name a deliverable instead of counting it. Absent only when the
   * version row is gone — the link is kept so the count stays honest.
   */
  work?: GoalGraphWorkVersionDisplay;
  workVersionId: string;
}

/**
 * What a linked Work version shows without a second round-trip. Taken from the
 * immutable version row rather than the live Work: the graph records what the
 * task delivered at that moment, and a title edited later does not rewrite the
 * goal's history.
 */
export interface GoalGraphWorkVersionDisplay {
  /**
   * Proof that a `document` Work is bound to an agent, and therefore openable
   * in-app. It is the binding row's id, NOT a route parameter — the document
   * route resolves {@link resourceId}.
   */
  agentDocumentId?: string;
  /** File-store identity of a `file` Work — what acceptance evidence cites it by. */
  fileId?: string;
  /** Size in bytes of a `file` Work, when it was persisted. */
  fileSize?: number;
  /** Durable download target of a `file` Work, which keeps it out of `url`. */
  fileUrl?: string;
  identifier: string | null;
  /** MIME type of a `file` Work, when it was persisted. */
  mimeType?: string;
  /** Canonical resource identity — the document id an in-app link addresses. */
  resourceId: string | null;
  /** What the Work is beyond its type, e.g. `github_pull_request`; draws its state glyph. */
  resourceType?: WorkResourceType;
  status: string | null;
  title: string | null;
  type: WorkType;
  /** Canonical http(s) open target, for Works that live outside the app. */
  url: string | null;
  workId: string;
}

/** Where a task node's own verification stands, for a reader scanning the goal. */
export interface GoalNodeAcceptance {
  /**
   * The acceptance's current round, counted. Read in the same batched pass as
   * the rows themselves so a surface can show each level's standing without
   * opening it; absent when the acceptance has no round yet, which is not the
   * same as a round that judged nothing.
   */
  checks?: VerifyCheckTally;
  id: string;
  status: AcceptanceStatus;
}

export interface GoalGraphSnapshot {
  /**
   * Verification state per task node, keyed by node id. Every dispatched task
   * gets its own Acceptance, but the goal used to show only the standard it was
   * judged against and never the judgment — so the page could say a task
   * finished without saying whether it held up.
   */
  acceptances?: Record<string, GoalNodeAcceptance>;
  /**
   * The agent each dispatched task node is assigned to, keyed by node id. A
   * goal can route its tasks to an executor other than the supervising agent,
   * and a task title alone never says who is doing the work.
   */
  assignees?: Record<string, string>;
  decisions: GoalGraphDecision[];
  /**
   * When an active task node's newest run delivered, present only while that
   * node is waiting on verification to settle. A verify-bound task holds its
   * node `active` with an already-`completed` topic, which contributes no
   * heartbeat — without this the client reads the wait as lost.
   */
  deliveredAt?: Record<string, Date>;
  edges: GoalGraphEdge[];
  events: GoalGraphEvent[];
  goal: GoalItem;
  nodes: GoalGraphNode[];
  /**
   * When the coordinator retries each active task node a usage window refused
   * (the reset plus its safety margin). Such a Task is held `paused` with no
   * running run, so it has no heartbeat — without this the client reads the
   * wait as lost.
   */
  quotaRetryAt?: Record<string, Date>;
  /**
   * The wrap-up report: whether it is being written, done or failed, and the
   * newest submitted version. Absent until the Goal-level acceptance has ended
   * and a wrap-up was dispatched.
   */
  report?: GoalReportState;
  /**
   * Live heartbeat per active task node id: the `agent_operations.updatedAt`
   * of the run behind it. The runtime refreshes that lease every ~90s, while
   * `goal_nodes.updatedAt` only moves on observations / status changes —
   * liveness judgements must use whichever of the two is newer.
   */
  runHeartbeats?: Record<string, Date>;
  /**
   * Rounds run and dollars spent so far, by the definition the coordinator
   * enforces the budget against. Present on a fetched graph; absent on the
   * snapshots the write paths return.
   */
  spend?: GoalSpend;
  workVersions: GoalGraphWorkVersionLink[];
}

/** What a goal has spent against what it is allowed to spend. */
export interface GoalSpend {
  /**
   * The same spend split per Task node, so the cost panel can say WHERE the
   * money went rather than only how much is left.
   */
  byTask: GoalTaskSpend[];
  /** Runs the graph's Task nodes produced — what `maxRounds` is counted in. */
  runs: number;
  /** USD across those runs; a run that has not settled contributes 0. */
  totalCost: number;
  /** Tokens across those runs; a run that has not settled contributes 0. */
  totalTokens: number;
}

/** One Task's share of a goal's spend. */
export interface GoalTaskSpend {
  runs: number;
  taskId: string;
  totalCost: number;
  totalTokens: number;
}

/**
 * Distill a graph snapshot into the structured goal overview that rides
 * `RuntimeInitialContext.goalOverview`. Shared by every transport (client
 * executor, gateway → server pipeline) so they ship identical data; the
 * context-engine injector owns rendering it into prompt text.
 */
export const buildGoalOverviewContext = (
  snapshot: GoalGraphSnapshot,
): InitialGoalOverviewContext => {
  let taskSeq = 0;
  return {
    goalId: snapshot.goal.id,
    findings: snapshot.nodes.filter((node) => node.kind === 'finding').map((node) => node.title),
    goal: {
      requirement: snapshot.goal.requirement,
      status: snapshot.goal.status,
      title: snapshot.goal.title,
    },
    pendingDecisions: snapshot.decisions
      .filter((decision) => decision.status === 'pending')
      .map((decision) => ({ question: decision.question })),
    tasks: snapshot.nodes
      .filter((node) => node.kind === 'task')
      .map((node) => ({ seq: ++taskSeq, status: node.status, title: node.title })),
  };
};

export type GoalTickOutcome =
  'advanced' | 'achieved' | 'waiting_human' | 'waiting_external' | 'no_progress' | 'failed';

export interface GoalTickResult {
  goalId: string;
  message: string;
  nodeId?: string;
  outcome: GoalTickOutcome;
  taskId?: string;
}
