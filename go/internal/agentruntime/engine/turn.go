package engine

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync/atomic"
	"time"

	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/conversationflow"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// turn is a claimed turn. One goroutine owns it.
type turn struct {
	*Engine
	turnState
	id    string
	claim *state.Claim
	// row is the operation the turn writes for, held the same for the lease
	// keeper, over how somebody else ended the operation.
	row  store.Turn
	held atomic.Pointer[store.Turn]
	over *store.EndedError
	// strained is set for a turn that lost several workers in a row.
	strained bool
	// read is when the saved state was in memory. advanced is set once a step was
	// done here.
	read     atomic.Pointer[time.Time]
	advanced atomic.Bool
	moving   atomic.Int32
	plan     *plan
	// amend collects what changed the plan since the start.
	amend amendment
	talk  conversationflow.Transcript
	// memory is set while a message of the conversation is not stored.
	memory *conversationflow.Memory
	// snapshots are what earlier requests added to the context, by answer.
	snapshots map[string]object
	// filled is set while the last request had placeholders that change.
	filled bool
	// withdrawn is set once the turn lost access to something in its context.
	withdrawn bool
	// admitted is set while nothing happened since its people were found to have
	// the right to it.
	admitted bool
	// known is set once this worker read the account that the turn runs as.
	known bool
	// deleted are the revoked sources that nobody can read any more.
	deleted map[string]bool
	// strange are the kinds of sources without a rule that were logged.
	strange map[string]bool
	// silent is when the database stopped telling about sources, in milliseconds,
	// and zero once it answered.
	silent int64
	// change is what the next save records, writes what it owes the database.
	change state.Change
	writes []write
	// told is shown after the next change of the database.
	told []Update
	// record keeps the trace, or is nil. The others are what it needs until the
	// next save: the conversation before a compression, the last result of a
	// call, and when the request in flight was sent.
	record Record
	before []any
	last   object
	clock  *clock
	// replies are the requests of the current step that ended, for its log line.
	replies []replyLine
	// checks are the questions about sources of the current step, for its log
	// line.
	checks checksLine
	// trial is set when the request is only measured.
	trial *trial
	// incomplete is set when some of the state is gone or out of reach. The turn is
	// only ended then.
	incomplete bool
	// partial is the newest piece of an answer whose device vanished.
	partial *modelruntime.Completion
	// alarm wakes the turn when its parent does not wait any longer.
	alarm *time.Timer
	// signaled receives when a signal arrived.
	signaled chan struct{}
	log      *slog.Logger
}

var (
	// errHandedOver ends the work on a turn that goes on elsewhere.
	errHandedOver = errors.New("the turn was handed over")
	// ErrStopped interrupts a step because the user stopped the turn. It is also
	// the cause of the context of a device call that has to end on the device.
	// After any other cause, another worker asks for the call again.
	ErrStopped = errors.New("the turn was stopped")
	// errChanged interrupts a step whose request has to be built again.
	errChanged = errors.New("the plan changed")
)

// failure ends a turn with an error. Value is what the rules and the stored
// error read: an object, or a rules.Exception.
type failure struct{ value any }

func (f *failure) Error() string {
	switch value := f.value.(type) {
	case agentruntime.Exception:
		return str(value.Fields.Get("message"))
	case object:
		return str(value.Get("message"))
	}
	return "the turn failed"
}

// Kind names it for a log. Its message can quote the conversation.
func (f *failure) Kind() string {
	fields, _ := f.value.(object)
	if thrown, ok := f.value.(agentruntime.Exception); ok {
		if fields = thrown.Fields; thrown.Kind != "" {
			return thrown.Kind
		}
	}
	if fields == nil {
		return "Error"
	}
	if message := str(fields.Get("message")); message == agentruntime.EmptySummaryText {
		return message
	}
	return cmp.Or(str(fields.Get("type")), str(fields.Get("name")), "Error")
}

// load reads the turn from its saved parts. A plan that cannot be read fails
// the turn: another worker would read the same.
func (t *turn) load(ctx context.Context) error {
	start := &agentruntimev1.StartRequest{}
	t.freshChange()
	t.plan = &plan{start: start, route: &agentruntimev1.ModelRoute{}, materials: js.Obj(), tools: js.Obj()}
	if err := t.readStart(start); err != nil {
		return unreadable(err)
	}
	// What was read here is copied by now, and the values are large.
	defer func() {
		now := time.Now()
		t.read.Store(&now)
		t.claim.Loaded()
	}()
	t.plan.route = start.GetRoute()
	if last := start.GetLimits().GetStopMs(); last > 0 {
		t.alarm = time.AfterFunc(time.UnixMilli(last).Sub(t.Now()), func() { nudge(t.signaled) })
	}
	if t.Recorder != nil {
		t.record = t.Recorder.Open(start)
	}
	if saved := t.claim.Parts[renewedPart]; saved != nil {
		next := &agentruntimev1.Plan{}
		if err := proto.Unmarshal(saved, next); err != nil {
			return unreadable(err)
		}
		t.plan.start = renewed(start, next)
	}
	if saved := t.claim.Parts[planPart]; saved != nil {
		if err := unmarshal(saved, &t.amend); err != nil {
			return unreadable(err)
		}
	}
	if err := t.restore(); err != nil {
		return unreadable(err)
	}
	planned := t.replan(ctx)
	if err := t.recall(start); err != nil {
		return unreadable(err)
	}
	if planned != nil {
		return planned
	}
	if t.Next == "" {
		t.activate()
		t.Next, t.Parent = asking, start.GetUserMessageId()
		if start.GetAssistantMessageId() != "" {
			t.Answers, t.Answer, t.Fresh = 1, start.GetAssistantMessageId(), true
		}
		if start.GetCause() != nil {
			return t.beginWithCause(start.GetCause())
		}
	}
	return nil
}

// recall reads the conversation. Changes of its older rows need the history to
// be there, which only the start has until a summary replaces it.
func (t *turn) recall(start *agentruntimev1.StartRequest) error {
	if t.claim.Parts[basePart] == nil {
		first := t.plan.materials
		if t.plan.start != start {
			// Only the start has the conversation.
			var err error
			if first, err = parseObject(start.GetContext().GetMaterialsJson(), "materials"); err != nil {
				return err
			}
		}
		t.talk.Base = list(obj(first.Get("input")).Get("messages"))
		if conversationflow.Unstored(t.talk.Base) {
			if !t.Reread {
				t.memory = &conversationflow.Memory{History: t.talk.Base}
			}
			// The rows by themselves. Recordings from before they were sent have none.
			t.talk.Base = list(first.Get("storedMessages"))
			if !first.Has("storedMessages") {
				t.talk.Base = conversationflow.Group(conversationflow.Rows(list(obj(first.Get("input")).Get("messages"))))
			}
		}
	}
	if err := t.restoreTalk(); err != nil {
		return err
	}
	return nil
}

// renew goes on with what a run started now would get. The previous engine
// started one after every decision. What changed the plan before is part of it.
func (t *turn) renew(ctx context.Context, next *agentruntimev1.Plan) error {
	encoded, err := proto.Marshal(next)
	if err != nil {
		return err
	}
	t.change.Set[renewedPart] = encoded
	t.plan.start, t.amend = renewed(t.plan.start, next), amendment{Model: t.amend.Model}
	if err = t.keepPlan(); err != nil {
		return err
	}
	if err = t.replan(ctx); err != nil {
		return err
	}
	t.activate()
	t.overhear()
	return nil
}

// overhear takes in what other members of the group said while the turn waited
// for the decision.
func (t *turn) overhear() {
	for _, one := range list(t.plan.materials.Get("overheard")) {
		if message := obj(obj(one).Get("message")); message != nil && !t.talk.Knows(message.Get("id")) {
			t.put(conversationflow.JoinAfter(message, obj(one).Get("after")))
		}
	}
}

// activate restores the tools that were activated before the run.
func (t *turn) activate() {
	t.Activated = nil
	manifests := obj(t.plan.tools.Get("manifestMap"))
	for _, tool := range list(t.plan.materials.Get("activatedStepTools")) {
		t.Activated = append(t.Activated, obj(tool).With("manifest", manifests.Get(str(obj(tool).Get("id")))))
	}
	// A trace shows what the turn itself activated.
	t.Trace.Tools = len(t.Activated)
}

func unreadable(err error) error {
	return &failure{thrown("Error", "The turn cannot be read: "+err.Error())}
}

// replan reads the plan again after a change.
func (t *turn) replan(ctx context.Context) error {
	start := t.plan.start
	var catalog object
	if hash := start.GetToolset().GetCatalogHash(); hash != "" {
		var text []byte
		err := t.insist(ctx, func(ctx context.Context) (err error) {
			text, err = t.ledger.Catalog(ctx, hash)
			return err
		})
		if err != nil {
			return err
		}
		if text == nil {
			return unreadable(errors.New("its tool catalog is gone"))
		}
		if catalog, err = parseObject(string(text), "tool catalog"); err != nil {
			return unreadable(err)
		}
	}
	next, err := newPlan(start, catalog, &t.amend)
	if err != nil {
		return unreadable(err)
	}
	t.plan = next
	return nil
}

// run works on the turn until it ends, waits, or goes to another worker. The
// last two are errSettled and errHandedOver.
func (t *turn) run(ctx context.Context) error {
	err := t.resume(ctx)
	for {
		var failed *failure
		var ended *store.EndedError
		switch {
		case err == nil, errors.Is(err, ErrStopped), errors.Is(err, errChanged):
		case t.claim.Phase == state.Sealed:
			return err
		case errors.As(err, &failed):
			t.fail(failed.value)
		case errors.Is(err, store.ErrGone):
			// The conversation was deleted. What it still owes the database
			// has no place anymore.
			t.writes = nil
			if t.End == nil || t.End.Status == "done" {
				t.fail(t.gone())
			}
		case errors.As(err, &ended):
			// Somebody else ended the operation. Its row stays as it is.
			if t.End == nil {
				t.withdraw()
				t.end(end{Status: "interrupted", Reason: "interrupted"})
			}
			t.writes = nil
		default:
			refused := store.Refused(err)
			if refused == nil || !t.givesUp(ctx, err, refused) {
				return err
			}
			if err = t.refused(ctx, err, refused); err != nil {
				continue
			}
		}
		if err = t.hear(ctx); err == nil {
			if err = t.step(ctx); err == nil {
				t.advanced.Store(true)
			}
		}
	}
}

// resume continues where the last worker stopped.
func (t *turn) resume(ctx context.Context) error {
	if err := t.insist(ctx, func(ctx context.Context) (err error) {
		t.row, err = t.Store.Claim(ctx, t.id, int64(t.claim.Epoch))
		return err
	}); err != nil {
		if late, broken := t.late(ctx, err); late || broken != nil {
			return broken
		}
		t.row.ID = t.id
		if !errors.Is(err, store.ErrGone) && !errors.As(err, &t.over) {
			return err
		}
		// Read the turn all the same, its end has to be reported.
		if broken := t.load(ctx); broken != nil {
			var failed *failure
			if !errors.As(broken, &failed) {
				return broken
			}
		}
		if t.claim.Phase == state.Sealed {
			return t.commitEnd(ctx)
		}
		return err
	}
	t.held.Store(&t.row)
	if err := t.load(ctx); err != nil {
		return err
	}
	_, open := t.turnState.openCalls()
	t.show("claimed", &Claimed{Start: t.plan.start, Epoch: t.claim.Epoch, Open: open})
	if t.claim.Phase == state.Sealed {
		return t.commitEnd(ctx)
	}
	t.tellAgain()
	if err := t.flush(ctx); t.opensSummary() && withoutSummary(err) {
		// The step decides again, and goes on without a summary when it cannot be
		// had.
		t.Summary, t.writes = nil, nil
	} else if t.storesSummary() && withoutSummary(err) {
		t.writes = nil // The step tries it once more, for the same reason.
	} else if err != nil {
		return err
	}
	// Nobody knows what became of a request that the last worker made.
	t.asked("unknown", nil, nil)
	if t.claim.Crashes > 0 && t.Reply == nil {
		// The step starts over, and may fail as often as the first time.
		t.Failed = 0
	}
	if (t.incomplete || t.claim.Crashes >= state.MaxCrashes) && t.Next != ending {
		return t.giveUp(ctx)
	}
	// A wait that the database refused is over, and only its end is left.
	if t.claim.Phase == state.Parking && t.End == nil {
		return t.park(ctx)
	}
	if t.Waiting != nil {
		t.Waiting.Again = true
	}
	return t.mayGoOn(ctx)
}

// late drops a turn whose operation ran or ended before this record of it
// existed: the request to start it was repeated after everything was over. It
// has nothing to report, unless somebody wrote to it since.
func (t *turn) late(ctx context.Context, found error) (bool, error) {
	var over *store.EndedError
	if t.claim.Epoch != 1 || !errors.Is(found, store.ErrFenced) && !errors.As(found, &over) {
		return false, nil
	}
	steers, err := t.claim.Steers(ctx)
	if err != nil || over != nil && len(steers) > 0 {
		return false, err
	}
	if err = t.ledger.Drop(ctx, t.id); err != nil {
		return false, err
	}
	t.log.Info("a turn that was over is not run again", "found", found)
	return true, errSettled
}

// abandon gives up a turn that keeps losing its workers.
func (t *turn) abandon() {
	const reason = "lease_expired"
	message := "Operation abandoned: " + reason
	stored := js.Obj("body", js.Obj("message", message, "reason", reason), "message", message, "type", "OperationInactivityTimeout")
	t.withdraw()
	t.mark(stored, nil)
	t.show("error", js.Obj("error", message, "errorType", stored.Get("type")))
	t.end(end{Status: "abandoned", Reason: reason, Error: stored})
}

func (t *turn) step(ctx context.Context) error {
	if t.Stop != nil && t.Next != ending && !t.owes() {
		return t.halt(ctx)
	}
	if t.Next == asking && t.Waiting != nil && t.Waiting.Client != nil {
		return t.awaitClient(ctx)
	}
	switch t.Next {
	case asking:
		return t.ask(ctx)
	case compressing:
		return t.compress(ctx)
	case acting:
		return t.act(ctx)
	case ending:
		return t.finish(ctx)
	}
	return fmt.Errorf("unknown phase %q", t.Next)
}

// halt ends a turn that the user stopped.
func (t *turn) halt(ctx context.Context) error {
	waited := t.Waiting != nil // An answer that came with the stop ends the wait.
	if err := t.lastDecisions(ctx); err != nil {
		return err
	}
	t.interrupt(waited)
	return nil
}

// owes reports an answer of a model that the turn got and has not used yet. It
// comes before anything that arrived later. An answer without calls was the last
// one, unless the turn finds a reason to go on.
func (t *turn) owes() bool {
	last := t.Next == acting && t.Round != nil && !t.Round.Planned && len(t.Round.Sent) == 0 && len(t.Round.Calls) == 0
	return last || t.Reply != nil || t.Summary != nil && t.Summary.Reply != nil
}

// hear applies the signals that arrived since the last call.
func (t *turn) hear(ctx context.Context) error {
	if t.claim.Phase == state.Sealed {
		return nil
	}
	var received []state.Received
	err := t.insist(ctx, func(ctx context.Context) (err error) {
		received, err = t.claim.Signals(ctx)
		return err
	})
	if err != nil {
		return err
	}
	lost := false
	for _, one := range received {
		if one.Body == nil {
			lost = true
			continue
		}
		signal := &agentruntimev1.SignalRequest{}
		if err = proto.Unmarshal(one.Body, signal); err != nil {
			return err
		}
		if err = t.apply(ctx, signal, one); err != nil {
			return err
		}
	}
	if last := t.plan.start.GetLimits().GetStopMs(); last > 0 && t.millis() >= last && t.Stop == nil && t.End == nil {
		t.Stop = &stopped{Reason: outOfTime, At: last}
	}
	if lost && t.Stop == nil && t.End == nil && !t.incomplete {
		return unreadable(errors.New("a message to it is gone"))
	}
	return nil
}

// outOfTime is the reason of a turn that was stopped because its parent does
// not wait any longer.
const outOfTime = "timeout"

func (t *turn) apply(ctx context.Context, signal *agentruntimev1.SignalRequest, from state.Received) error {
	body := from.Body
	switch kind := signal.GetKind().(type) {
	case *agentruntimev1.SignalRequest_Stop:
		if t.Stop == nil {
			t.Stop = &stopped{Reason: kind.Stop.GetReason(), At: signal.GetSentAtMs()}
		}
	case *agentruntimev1.SignalRequest_SwitchModel:
		// Until the next request, all there is comes from the model so far.
		next := &otherModel{Route: kind.SwitchModel.GetRoute()}
		if text := kind.SwitchModel.GetDefinitionsJson(); text != "" {
			value, err := js.Parse(text)
			if err != nil {
				return err
			}
			next.Definitions = append(js.Array{}, list(value)...)
		}
		var err error
		if next.Materials, err = parseObject(kind.SwitchModel.GetMaterialsPatchJson(), "materials patch"); err != nil {
			return err
		}
		if last := t.amend.Model; last != nil {
			next.Materials = merge(last.Materials, next.Materials)
			if next.Definitions == nil {
				next.Definitions = last.Definitions
			}
		}
		t.amend.Model = next
		return t.keepPlan()
	case *agentruntimev1.SignalRequest_FinishEarly:
		if entry := kind.FinishEarly.GetEntryId(); t.Early == nil || t.Early.Entry != entry {
			t.Early = &early{Entry: entry, Seq: from.Seq}
		}
		t.Early.Last = from.Seq
	case *agentruntimev1.SignalRequest_WithdrawSteer:
		if t.Early != nil && t.Early.Entry == kind.WithdrawSteer.GetId() {
			t.Early = nil
		}
	case *agentruntimev1.SignalRequest_Decision:
		t.Decisions, t.Decided = append(t.Decisions, decided{Part: fmt.Sprintf("%s%08d", decisionPrefix, from.Seq), body: body}), from.Seq
		t.Executor = orElse(kind.Decision.GetPlan().GetLlmExecutorJson(), t.Executor)
		if kind.Decision.GetPlan() != nil && t.amend.Model != nil {
			// The plan knows the model that was chosen before. One that is
			// chosen from now on counts after it.
			t.amend.Model = nil
			return t.keepPlan()
		}
	case *agentruntimev1.SignalRequest_ClientReady:
		if w := t.Waiting; w != nil && w.Client != nil && w.Client.Call == kind.ClientReady.GetCallId() && t.Next == asking {
			w.Client.Ready, t.Executor = true, orElse(kind.ClientReady.GetLlmExecutorJson(), t.Executor)
		}
	case *agentruntimev1.SignalRequest_ToolResult:
		t.received(kind.ToolResult.GetDispatchId(), body)
		return t.amended(ctx, kind.ToolResult.GetMaterialsPatchJson())
	case *agentruntimev1.SignalRequest_ToolInput:
		t.received(kind.ToolInput.GetDispatchId(), body)
	}
	return nil
}

func (t *turn) received(dispatch string, body []byte) {
	if t.Results == nil {
		t.Results = map[string][]byte{}
	}
	t.Results[dispatch] = body
}

// amended records a change of the plan and applies it.
func (t *turn) amended(ctx context.Context, patch string) error {
	changes, err := parseObject(patch, "materials patch")
	if err != nil {
		return err
	}
	if changes.Len() > 0 {
		t.amend.Materials = merge(t.amend.Materials, changes)
		if next := t.amend.Model; next != nil {
			// What came later counts after the switch as well.
			next.Materials = merge(next.Materials, changes)
		}
	}
	if err = t.keepPlan(); err != nil {
		return err
	}
	return t.replan(ctx)
}

func (t *turn) keepPlan() error {
	encoded, err := marshal(&t.amend)
	if err == nil {
		t.change.Set[planPart] = encoded
	}
	return err
}

// replanned reports whether the plan changed since the start, saved or not.
func (t *turn) replanned() bool {
	return t.claim.Parts[planPart] != nil || t.change.Set[planPart] != nil
}

// switchModel goes on with the model that somebody chose since the last
// request.
func (t *turn) switchModel(ctx context.Context) error {
	next := t.amend.Model
	if next == nil {
		return nil
	}
	t.amend.Model, t.amend.Route = nil, next.Route
	if next.Definitions != nil {
		t.amend.Definitions = next.Definitions
	}
	t.amend.Materials = merge(t.amend.Materials, next.Materials)
	if err := t.keepPlan(); err != nil {
		return err
	}
	return t.replan(ctx)
}

// commit saves a decision that a newer signal could change. It hears that
// signal first, and gives up the decision when the signal concerns it.
func (t *turn) commit(ctx context.Context) error {
	for {
		plan := t.plan
		if err := t.hear(ctx); err != nil {
			return err
		}
		if t.Stop != nil {
			return ErrStopped
		}
		if t.plan != plan || t.amend.Model != nil && t.Next == asking {
			return errChanged
		}
		if err := t.save(ctx, true); !errors.Is(err, state.ErrAhead) {
			return err
		}
	}
}

// begin starts a step, unless it did before.
func (t *turn) begin() {
	if t.count() {
		t.stepping()
	}
}

// count counts a step and applies the limits of the run. It reports whether the
// step is new.
func (t *turn) count() bool {
	if t.Begun {
		return false
	}
	t.Begun = true
	t.Step++
	t.Steps++
	t.StepAt = t.millis()
	limits := t.plan.start.GetLimits()
	switch most := int(limits.GetMaxSteps()); {
	case t.Forced != "":
	case most > 0 && t.Step > most:
		t.Forced = stepLimit
	case limits.GetMaxLlmCalls() > 0 && t.Progress.LLMCalls-t.CallsBefore >= int32(limits.GetMaxLlmCalls())-1:
		// Only one call is left, which has to be the answer.
		t.Forced = stepLimit
	case limits.GetDeadlineMs() > 0 && t.Now().UnixMilli() >= limits.GetDeadlineMs():
		t.Forced = timeLimit
	}
	return true
}

func (t *turn) stepping() {
	// It follows the end of the step before, which may still wait.
	t.tell("step_start", js.Obj("llmCalls", float64(t.Progress.LLMCalls)))
	if len(t.told) == 1 {
		t.showTold()
	}
}

const (
	stepLimit = "step_limit"
	timeLimit = "time_limit"
)

// handOver leaves the turn to another worker. When this one is replaced, that is
// one of the next release.
func (t *turn) handOver(ctx context.Context) error {
	if err := t.save(ctx, false); err != nil {
		return err
	}
	if err := t.claim.Release(ctx, 0, t.Engine.leaving()); err != nil {
		return err
	}
	return errHandedOver
}

func (t *turn) gone() object {
	return js.Obj("errorType", "ConversationParentMissing", "message",
		fmt.Sprintf("Conversation parent message %s no longer exists. It was likely deleted while the operation was running.", t.Parent))
}

func (t *turn) show(kind string, data any) { t.showAs(kind, t.Answer, data) }

func (t *turn) showAs(kind, answer string, data any) {
	if t.Viewer != nil {
		t.Viewer.Show(t.id, t.update(kind, answer, data))
	}
}

func (t *turn) update(kind, answer string, data any) Update {
	u := Update{Kind: kind, Answer: answer, Step: max(t.Steps-1, 0), Data: data}
	if t.Call != nil {
		u.Call, u.Relay = t.Call.ID, t.Call.Relay
	}
	return u
}

// tell shows something once the database has the rows it is about: those who
// watch read them again.
func (t *turn) tell(kind string, data any) { t.told = append(t.told, t.update(kind, t.Answer, data)) }

func (t *turn) showTold() {
	for _, u := range t.told {
		if t.Viewer != nil {
			t.Viewer.Show(t.id, u)
		}
	}
	t.told = nil
}

// stepped tells that a step is complete.
func (t *turn) stepped() {
	t.tell("step_complete", js.Obj("llmCalls", float64(t.Progress.LLMCalls), "nextStepScheduled", false, "stepIndex", float64(max(t.Steps-1, 0))))
}

func (t *turn) millis() int64 { return t.Now().UnixMilli() }

func (t *turn) nowText() string { return isoTime(t.Now()) }
