# CLI main Agent Goals

`lh goal create "Research objective" --agent <agent-id> --task-agent <executor-id> --requirement "Delivery contract" --max-manager-turns 12 --max-rounds 10`

The main Agent is the goal's own `agentId`: the agent that supervises the goal,
owns its entry in the agent's goal list, and runs every planning turn. `--agent`
defaults to `LOBEHUB_AGENT_ID` in the CLI and to `createdByAgentId` for the
application tool. `config.manager` carries only the turn policy, never an
identity. `--task-agent` (`config.taskAgentId`) routes the Tasks the coordinator
creates to a dedicated executor; without it the goal agent does its own Tasks.
`lh goal set-agent` hands supervision to another agent; `lh goal set-task-agent`
changes the executor. Neither replaces the other.

`lh goal bind-topic <goal-id> [--force] [--goal-only]`, run inside an agent
topic, attaches an existing goal to that topic and leaves it where
`lh goal create --topic` would have: the topic's agent is the goal
agent (unfinished Tasks follow as with `set-agent`), the topic is the
goal's `topic` subject, `config.manager` exists (an existing policy is kept), and
`managerState.topicId` is the topic, so later planning turns are
dispatched there. Graph, Tasks, budgets and status are untouched. The binding run
is adopted as a planning turn (and prints its `--token`) only when nothing is in
flight — no unsettled turn and no unfinished Task — because an adopted turn holds
task coordination until it settles. A goal bound to another topic or task
needs `--force`; the previous topic joins `previousTopicIds`, and the move is
recorded as a goal event. Finished goals and goals with a planning turn in flight
elsewhere are refused. Like `create --topic`, the topic comes from
the run's operation; an operation-token run (device or gateway) needs the
`goal:manage` capability that a user-sent run (or any `/goal` run) carries.

A topic goal (`create --topic`, `/goal`) opens as a `draft` when the CLI asks
for one (`draft: true`, sent by every CLI that has `lh goal start`; an older CLI
gets a goal that runs at once). The coordinator leaves a draft alone: its agent
arranges the graph — seed tasks, `add-node`, `add-edge`, even a submitted plan —
and `lh goal start` (or the goal page's Start) moves it to `running`
(`start.ts`). `pause` and `resume` refuse a draft, so `start` stays the only way
in. Starting a draft that already holds work settles the adopted planning turn
on the spot, so dispatch does not wait for the creating run to exit; a plan
submitted on that turn afterwards is refused (`started_from_draft`). An empty
draft keeps the turn open for a plan. `start --rollout` folds the seed tasks
into a batch: the probes are re-created inside it and the other seeds leave the
graph as roster units, their descriptions kept as unit notes
(`rollout.unitBriefs`). A folded seed may depend only on a probe, and folded
seeds need distinct titles; anything else is refused rather than dropped.

The main Agent must have a working shell and an authenticated `lh` CLI in its
execution environment (for example a configured device Kimi/Codex Agent). Its
normal Agent configuration selects the runtime; dispatch uses the same
`execAgent` service as `lh agent run`. There is no exclusive supervisor tool set.
Manager mode is explicit: pass `--max-manager-turns` through the CLI or
`config.manager` through the API after ensuring the Agent has a working CLI.
Without explicit planning options, ordinary unseeded goals keep the coordinator
planner. Seed/exploration/legacy supervision paths retain their existing planning
behavior. A supervision handoff moves the management conversation into the new
agent's history at once — the Goal's `managerState.topicId` is re-pointed to a
Topic created for the new agent, so the supervision panel and its "open
conversation" link follow the handoff immediately. A handoff that lands while a
turn is unsettled is migrated by the next claim instead, because `settleInFlight`
finds that turn's run through the old `topicId`. The conversations the Goal plans
in before each move are kept in `managerState.previousTopicIds` and still count
toward its management spend.

The main Agent reads `lh goal show`, `lh task view`, `lh topic view`, and document
commands. It submits a JSON file through `lh goal plan <goal-id> --token <turn> --file plan.json`. The runtime supplies `LOBEHUB_OPERATION_ID`. Plan actions:

- `tasks`: reason and 1–10 objects with title/description and an optional
  `dependsOn` list — existing task node IDs (earlier rounds) or 0-based indexes of
  earlier tasks in the same plan. Each entry becomes a `depends_on` edge, so the
  graph lays rounds out in order instead of one flat row; a forward index, an
  unknown node or a retired/rejected node rejects the whole plan before anything
  is written. All existing work must first be settled. The coordinator creates
  and runs ordinary Tasks. The terminal acceptance Task depends on the delivered
  leaf Tasks, so it renders after the work it closes.
  A `tasks` plan may add `rollout` — `recipe`, `units` (titles or
  `{title, description}`) and optional `variants` — to declare one repeated
  mould. Its `tasks` (2-5) become the probes of a `batch`, the units wait in
  `rolloutState`, and the coordinator's gate releases them wave by wave
  (`rolloutBatch.ts`, the same builder the system planner uses after `spec.ts`).
  The judgement is the main Agent's: only a malformed declaration, a Goal with
  rollout `off`, a takeover turn or a batch already in flight is refused. While
  a batch is in flight no uninvited turn starts, so the gate — not a planning
  turn — answers the moment its members settle. The probe wave is the
  exception: once a round's probes settle, the coordinator first hands them to
  the main Agent as a `rollout_distill` takeover (`probeDistill.ts`). It reads
  what the probes ran into and answers `revise_plan` with the full plan, which
  becomes the plan skill's next version, and the same advance judges the gate
  straight from that step, so the owner reviews the probes against the plan
  they taught. A probe whose delivery falls short of that plan (a skipped step,
  failing CI, open review) the Agent names in `rerun`: it re-opens in place on
  the plan, continuing its delivery, and the round is distilled again once the
  re-runs settle, before the gate judges it. Without a
  turn to spend, the gate judges them on the plan as written.
- `verify`: reason; requests the ordinary independent final acceptance Task.
  This does not mark the Goal achieved.
- `retry`: reason (checkpoint-aware recovery instruction), taskId and exact
  failedOperationId. Only the existing confirmed transport-failure policy permits
  retry, with Task attempt limits and Goal budget checks.
- `escalate`: concrete reason; pauses the Goal for a person.

A row-locked server receipt binds each turn to its Goal, configured Agent,
Topic, source-message identity and graph snapshot. First submission wins; a
repeat cannot replace it or create duplicate Tasks. Stopped Goals, human Gates,
stale input and unrelated operations reject writes. Work is not dispatched until
the main turn's terminal operation is observed. A backend losing the dispatch
response adopts the operation through its stable source-message identity.

The main Agent may be combined with seed Tasks, exploration and supervision; they
are ordered layers, not rivals. On a Goal that has no exploration planner the main
Agent leads planning as before. On a Goal that has one, the system planner owns
the ordinary path and the main Agent only starts a turn when the coordinator is
about to stop the Goal on a person — the failure matched no recovery branch, the
attempt budget ran out, or the reason could not be classified. That handover point
is `gateOrTakeOver`, and the ladder there is supervision first (known transport
failures), then the main Agent, then the human Gate. An uninvited turn never
claims a failure on a Goal with supervision enabled, or it would reach that
failure before the supervisor does and spend a planning turn on something the
supervisor recovers on its own. A turn already in flight is
settled on every tick regardless of who leads, or its plan would never land.

A takeover turn is told which problem it inherited and is expected to answer with
a corrective Task, independent verification, a diagnosed retry, or `escalate` —
and all four can actually commit. The unfinished-work guard on `tasks` / `verify`
is waived for an invited turn: it exists to stop an uninvited one from double
planning the frontier, while a takeover's inherited Task is stuck by definition.
`retry` remains limited to recognised transport failures, and the prompt says so
rather than advertising a move that will be refused.

A `tasks` or `verify` plan from a takeover turn also RETIRES the node it inherited,
because accepting a plan is not the same as the Goal moving: a nonterminal blocked
node is reached by the next tick's frontier before the corrective node, which routes
straight back to the Gate, and terminal verification cannot start while it is
unfinished. Retiring is the same move the human Gate offers under "Retire task",
scoped to the single node the turn was invited about and attributed to the Agent.

The terminal acceptance node is excluded from that retirement.
`decideWithoutFrontier` finds the acceptance task by TITLE regardless of status, so
retiring it parks the Goal on `no_progress` with neither a Gate nor a verdict;
failing the Goal belongs to the Gate's own `retire` answer, which is coupled to that
option rather than to the node's status. A takeover invited for a FAILED terminal
acceptance does start — the acceptance guard is uninvited-only — but it is accepted
only as an `escalate`: a corrective task returns to the same failed node and `verify`
sets `readyForAcceptance` without producing a fresh run, so both would strand.
Refusing at submit keeps the prompt's offer and the server's answer identical, and
the prompt names the limit so a turn is not spent discovering it. Letting corrective
work supersede a failed acceptance is a lifecycle change, not a validation one.

Retirement is also refused when something `depends_on` the stuck node: a prerequisite
counts as met only when it is `resolved`, and the graph has no edge removal, so the
dependents cannot be rewired onto the replacement and would sit behind a prerequisite
that can never resolve. Those blocks go to the Gate.

**Known gap.** Exploration's own stop conditions — the experiment limit, a spent
revision allowance, a planner error — pause the Goal directly instead of passing
through `gateOrTakeOver`, and `eligible()` then rejects the paused Goal. So the one
planner whose "I am out of moves" most deserves a second opinion never reaches the
main Agent. Closing that needs an invited turn to be allowed to revive a Goal the
system paused, which changes who may restart it.
which puts the Gate back with its original reason, one turn later and with the
Agent's diagnosis appended to the question. An escalation from a takeover turn
deliberately does NOT pause the Goal the way an ordinary planning turn's does: the
coordinator opens that Gate on the next tick, and a paused Goal would never reach
it. The same problem is never handed over twice — `managerState.problem` records what a
turn was invited for, keyed by **task and reason together**, because
"Task attempt budget was exhausted" is the same sentence for every Task that
reaches it and a reason-only key made the next Task inherit the previous one's
answer. Any committed plan counts as an answer, not just `escalate`: if the Agent's
move did not unstick the Goal, handing the same problem back only buys the same
move, so the Gate is the honest next step and the Agent's reasoning rides on it. An invited turn with no turn budget left declines rather than
pausing, so the Gate keeps carrying the real question. Execution, delivery
verification and human Gates remain coordinator-owned.
Read `config.managerState` in the Goal graph for the current receipt and Topic.

Wakeups use the existing Goal scheduler (queued mode for restart durability).
After a confirmed terminal main operation without a plan, another turn can
reread the durable graph within the turn budget. A turn that ended in an error
gates the next one through `managerState.retryAfter`. The error is classified by
`classifyRunFailure` (`recoveryPolicy.ts`), the same classifier Task recovery
uses:

- A quota rejection that reports its reset, such as an external Agent's session
  limit, waits for that reset. The refused turn is not charged to the budget.
- A device that cannot be reached follows the Task offline schedule: 30 minutes,
  doubling to 8 hours, over six retries. These turns are not charged, and seeing
  the device online again ends the wait early. When the schedule runs out, the
  Goal pauses.
- Credentials, spend, permission or configuration errors pause the Goal at once.
- Anything else backs off exponentially from one minute up to 30 minutes and is
  charged. Five such turns in a row pause the Goal on the last error.

A pause clears these streaks, so resuming starts a fresh schedule. Before this, a
failing Agent was re-dispatched on every tick and spent the whole turn budget in
minutes. An unconfirmed running/missing
operation times out after 20 minutes and pauses without launching a replacement;
confirm its exit before resuming. Parked human/async-tool operations retain
ownership; a human wait is surfaced without starting another planning turn.
Deletion pauses under a row lock, cancels the latest main turn, and checks that
no concurrent resume or new claim occurred before removing the Goal. This is not worker-process resurrection or a
persistent device process journal. A committed plan survives an errored ending,
but coordinator dispatch still waits for that terminal operation.

Manager turns are capped separately (default 50, maximum 100). A cap the owner set
is a total. The default one stops a planner that loops, so it starts over once a
day for a Goal that waits and is woken (`managerTurnWindow`), which lets a Goal
watch something for months. Recorded manager
cost/tokens are included in detailed Goal spend. A turn's source message carries
the Goal it was dispatched for, so its cost stays with that Goal after a handoff
and a conversation shared with another Goal cannot charge its turns here. External subscription execution
can be unmetered, so a zero recorded cost is not proof of zero spend. The CLI sends operation-token plan submissions to a dedicated ingestion endpoint,
which checks the live operation principal and then the Goal turn binding. Normal
user credentials retain the existing scoped endpoint. Prompt instructions are not a
shell sandbox. Do not install a broad personal credential in an untrusted runtime.

Supervision is now a creation invariant — every new Goal gets it — so a Goal
created before that change keeps its original behavior, and `--supervise` no
longer exists as a flag.

Each new planning turn includes up to 20 recent Task comments (2,000 characters
per comment); the main Agent can read full comments through `lh task view`. A
comment digest rejects uncommitted plans when feedback changed since dispatch.
That check is optimistic at read time: concurrent comment writes do not share
the Goal lock, and feedback arriving after a committed plan does not stop
already dispatched work. Stale feedback requires a new bounded planning turn.

The accepted `verify` reason is persisted in the final Task's description as
main-Agent handoff context. This keeps document corrections and evidence notes
available to both the first delivery and repair attempts. The original Goal
requirement remains authoritative; handoff assertions are not acceptance evidence
or permission to weaken its criteria.

## Durable waits and measured continuation

The main Agent may submit `{"action":"wait","reason":"Await external evidence",
"until":"2026-12-01T00:00:00Z","event":{"type":"external.result","key":"job-123"}}`.
`until` must be in the future; it is always a fallback check, including when an
event is declared. All existing task nodes must be settled before waiting. The
Goal remains running, but no new model turn runs before the deadline or event.
The submitting operation must exit before a successor starts.

An authenticated producer delivers a result using `lh goal wake <id> --token <managerState.token> --event <delivery-id> --type external.result --key job-123 --reference <evidence-reference> --summary <short-observation> --json`. Type,
key and the current turn token must match; the first wake wins. Repeated or late
deliveries cannot wake a later wait. Events are evidence to reconsider, not proof
that the Goal succeeded. Store large datasets separately and pass references.

The server-owned manager receipt persists the wait across restarts. Queue
callbacks re-read it; the sweep includes elapsed waits and excludes quiet future
waits. In local scheduler mode, restart recovery requires the sweep. User pauses,
terminal states and pending human decisions prevent continuation. A stopped Goal
rejects events; redeliver after explicit resume or rely on the fallback deadline.
Events arriving before the wait commits are unmatched. This is not an event inbox
or an automatic webhook subscription service.

`goal.recordObservation` emits `metric.observed` with the metric key. Historical
observations predating the waiting turn are ignored; fresh below-target values
still wake an explicit observation wait. Direct generic metric writes do not emit
this event. Unmet measured acceptance on managed Goals returns the same contract
to another bounded planning turn, including when exploration normally leads.
Unmanaged Goals retain their measured-pause behavior. Goal budgets and manager
turn limits still apply; waiting does not itself spend another model turn.

An `ask` on an ordinary turn may carry `expiresAt`. While a question is open the
Goal stands still: observations are remembered but start no turn. Past the expiry
the next tick (queued for that time, with the sweep as its fallback) cancels the
decision and its inbox brief and starts a turn that plans from current evidence.
A takeover question cannot expire, because a blocked Task waits on its answer.

`lh goal note <id> "<text>"` (`goal.note`, `ownerInput.ts`) writes to the main Agent
of a Goal that runs or waits. The note is an append-only `note` event, read as
feedback without a Task. It ends a wait, and it withdraws the main Agent's own
open question, because a person who writes something else has answered it. A
coordinator gate stays open. A turn already planning is refused
(`review_changed`), so its plan cannot miss the note; while a Task runs, the note
waits for the next planning turn. Editing the requirement ends a wait the same way.

Deploy wait-capable coordinators before enabling wait-producing prompts. Old
coordinators do not understand the new receipt; pause active waiting Goals before
rolling back. Final delivery-verification repair remains a separate lifecycle.
