package engine

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"connectrpc.com/connect"

	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/conversationflow"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// phase is what a turn does next.
type phase string

const (
	asking      phase = "ask"      // request the model
	compressing phase = "compress" // summarize history, then ask
	acting      phase = "act"      // carry out what a reply asks for
	ending      phase = "end"      // store the outcome
)

// turnState is what the next worker needs besides the messages. Every change is
// saved before it takes effect outside of this process.
type turnState struct {
	Next phase `json:"next"`
	// Step counts model requests, tool rounds and compressions since the run
	// began. An approval begins a new run, as it did in the previous engine.
	Step int `json:"step"`
	// Begun is set while the current step is counted already.
	Begun bool `json:"begun,omitempty"`
	// Before is what earlier runs of this turn cost, for the cost limit.
	Before float64 `json:"before,omitempty"`
	// CallsBefore is how often earlier runs of this turn called a model, for the limit of calls.
	CallsBefore int32 `json:"callsBefore,omitempty"`
	// Steps counts all of them, for the database.
	Steps int `json:"steps"`

	// Answers counts the answers opened so far, and Answer is the row that
	// waits for the next reply.
	Answers int    `json:"answers"`
	Answer  string `json:"answer,omitempty"`
	Parent  string `json:"parent"`
	// Fresh is set until the first reply of the turn, and of what follows a
	// decision.
	Fresh bool `json:"fresh,omitempty"`
	// Summarized is set for the request after a compression, which is sent
	// without asking whether to compress.
	Summarized bool                      `json:"summarized,omitempty"`
	Compress   *agentruntime.Compression `json:"compress,omitempty"`
	Summary    *summary                  `json:"summary,omitempty"`

	Usage       object `json:"usage,omitempty"`
	Cost        object `json:"cost,omitempty"`
	Progress    store.Progress
	Guard       object   `json:"guard,omitempty"`
	FailedCreds object   `json:"failedCredentialInjections,omitempty"`
	Activated   js.Array `json:"activated,omitempty"`
	Found       object   `json:"found,omitempty"`
	// Unresolved counts replies in a row whose tool names meant nothing.
	Unresolved int `json:"unresolved,omitempty"`
	// Forced says which limit ends the run.
	Forced string `json:"forced,omitempty"`

	// Call is the model request in flight, Failed the attempts it took so far.
	Call   *llmCall `json:"call,omitempty"`
	Failed int      `json:"failed,omitempty"`
	// Reply is what the model answered while its images are being stored.
	Reply *modelReply `json:"reply,omitempty"`
	// BrokenOff counts the calls that the host left while a device or its model
	// gateway answered, since the last answer. AwaySince is when the gateway was
	// first not there, zero while it is.
	BrokenOff int   `json:"brokenOff,omitempty"`
	AwaySince int64 `json:"awaySince,omitempty"`

	Round *round `json:"round,omitempty"`
	End   *end   `json:"end,omitempty"`
	// Waiting is set from the moment the turn waits until it goes on.
	Waiting *waiting `json:"waiting,omitempty"`
	// Waited is how long people kept the turn waiting, Approvals how often.
	Waited int64 `json:"waited,omitempty"`
	// Executor is the client that took over the model calls of the turn, as it
	// declared itself.
	Executor string `json:"executor,omitempty"`
	// WaitUntil is when the wait ends that the current request had, if any.
	WaitUntil int64 `json:"waitUntil,omitempty"`
	Approvals int32 `json:"approvals,omitempty"`

	// Stop is set when the user stopped the turn.
	Stop *stopped `json:"stop,omitempty"`
	// Early names the queued message this turn should make room for.
	Early *early `json:"early,omitempty"`
	// Results are answers from outside that no round has used yet.
	Results   map[string][]byte `json:"results,omitempty"`
	Decisions []decided         `json:"decisions,omitempty"`
	// Decided is the number of the last decision among the signals.
	Decided uint64 `json:"decided,omitempty"`

	// StepAt is when the current step began, Track what reports about steps
	// repeat.
	StepAt int64    `json:"stepAt,omitempty"`
	Track  tracking `json:"track,omitzero"`

	// Shown are the facts a request showed that change without a call.
	Shown map[string]bool `json:"shown,omitempty"`

	// Reread is set once a decision made the turn forget the message that is not
	// stored, see transcript.Memory.
	Reread bool `json:"reread,omitempty"`

	// Rows is the number of saved rows, Fixes of changes to older ones.
	Rows  int `json:"rows"`
	Fixes int `json:"fixes,omitempty"`

	Trace traced `json:"trace,omitzero"`
}

// decided is a decision that was not carried out yet. It can bring the whole plan
// again, so it is a part of its own.
type decided struct {
	Part string `json:"part"`
	body []byte
}

type stopped struct {
	Reason string `json:"reason"`
	At     int64  `json:"at"`
}

// llmCall is a model request that was about to be sent when the state was
// saved.
type llmCall struct {
	ID      string `json:"id"`
	Started int64  `json:"started"`

	Epoch uint64             `json:"epoch"`
	Model agentruntime.Model `json:"model"`
	// Told is set once the trace has its outcome.
	Told bool `json:"told,omitempty"`
	// Relay is what a device of the user knows it by, Previous the call of the
	// worker or the host that is gone.
	Relay    string `json:"relay,omitempty"`
	Previous string `json:"previous,omitempty"`
}

// write is a change to the database that was decided. It is saved with the
// state and made afterwards, once or again: every one of them can be repeated.
type write struct {
	Open   *store.NewAnswer `json:"open,omitempty"`
	Drop   string           `json:"drop,omitempty"`
	Answer *store.Answer    `json:"answer,omitempty"`
	// Tools are the rows of calls below Parent: the reply that made them, or the
	// call whose further rows they are.
	Tools    []store.NewTool     `json:"tools,omitempty"`
	Parent   string              `json:"parent,omitempty"`
	Result   *store.ToolOutcome  `json:"result,omitempty"`
	Progress *store.Progress     `json:"progress,omitempty"`
	Users    []store.UserMessage `json:"users,omitempty"`
	Decision *store.Decision     `json:"decision,omitempty"`
	Group    *store.Group        `json:"group,omitempty"`
	// Summarized stores the text of a group, Ungrouped gives its messages back.
	Summarized *summaryText `json:"summarized,omitempty"`
	Ungroup    string       `json:"ungroup,omitempty"`
	// Ends are the calls whose results people hear of once this is stored. A
	// worker that makes the change for another one tells them.
	Ends []callEnd `json:"ends,omitempty"`
}

// callEnd is what the row of a call does not say about its end.
type callEnd struct {
	Row string `json:"row"`
	// Parent is the reply that made the call.
	Parent   string  `json:"parent"`
	Step     int     `json:"step"`
	Success  bool    `json:"success,omitempty"`
	Millis   float64 `json:"millis,omitempty"`
	Attempts int     `json:"attempts,omitempty"`
	Most     int     `json:"most,omitempty"`
}

type summaryText struct {
	ID, Text string
	Sources  []string
}

func (w *write) apply(ctx context.Context, db Store, turn store.Turn) error {
	progress := store.Progress{}
	if w.Progress != nil {
		progress = *w.Progress
	}
	switch {
	case w.Open != nil:
		return db.OpenAnswer(ctx, turn, *w.Open, w.Progress)
	case w.Drop != "":
		return db.DropAnswer(ctx, turn, w.Drop)
	case w.Answer != nil:
		return db.SaveAnswer(ctx, turn, *w.Answer, w.Progress)
	case w.Tools != nil:
		return db.OpenTools(ctx, turn, w.Parent, w.Tools)
	case w.Result != nil:
		return db.FinishTool(ctx, turn, *w.Result, progress)
	case w.Users != nil:
		return db.AddUserMessages(ctx, turn, w.Users)
	case w.Decision != nil:
		return db.Decide(ctx, turn, *w.Decision)
	case w.Group != nil:
		return db.OpenGroup(ctx, turn, *w.Group)
	case w.Summarized != nil:
		return db.FinishGroup(ctx, turn, w.Summarized.ID, w.Summarized.Text, w.Summarized.Sources)
	case w.Ungroup != "":
		return db.DropGroup(ctx, turn, w.Ungroup)
	}
	return store.ErrUnknownChange
}

// messageID derives the ID of a row from what it is, so that a repeated step
// writes the same row.
func messageID(parts ...any) string {
	sum := sha256.Sum256(js.Stringify(parts))
	return "msg_" + hex.EncodeToString(sum[:])[:18]
}

func (t *turn) answerID(n int) string {
	if n == 1 && t.plan.start.GetAssistantMessageId() != "" {
		return t.plan.start.GetAssistantMessageId()
	}
	return t.rowID(Row{Role: "assistant", ID: messageID(t.id, "assistant", float64(n))})
}

// rowID settles the ID of a new row.
func (t *turn) rowID(row Row) string {
	if t.RowID == nil {
		return row.ID
	}
	row.Turn = t.id
	return t.RowID(row)
}

const (
	statePart  = "state"
	writesPart = "writes"
	basePart   = "base"
	planPart   = "plan"
	// decisionPrefix is followed by what is unique about a decision.
	decisionPrefix = "decision:"
	// renewedPart is the last agentruntimev1.Plan that came with a decision.
	renewedPart = "renewed"
	// lastPart is the result of the only call of a step, for the trace.
	lastPart  = "last"
	rowPrefix = "row:"
	fixPrefix = "fix:"
	// historyPart and memoryPrefix are the parts of transcript.Memory.
	historyPart  = "history"
	memoryPrefix = "memory:"
)

// messages is the conversation as the previous engine had it at this point.
func (t *turn) messages() []any {
	if t.memory != nil {
		return t.memory.Messages()
	}
	return t.talk.Messages()
}

// rows are the messages of the conversation as the database has them.
func (t *turn) rows() []any { return t.talk.Flat() }

// remember keeps a message in the form the previous engine had it in memory. It
// matters only while a message of the conversation is not stored.
func (t *turn) remember(message object) {
	if t.memory == nil {
		return
	}
	for key, value := range message.Clone().All() {
		if js.IsUndefined(value) {
			message.Delete(key)
		}
	}
	at := t.memory.Put(message)
	t.change.Set[memoryPart(at)] = js.Stringify(message)
}

// reread takes over what was stored since, where the previous engine read the
// rows again. The messages with these IDs are only known from their rows.
func (t *turn) reread(ids ...string) {
	if t.memory == nil {
		return
	}
	t.keepMemory(t.memory.Without(ids...).Merge(t.talk.Flat(), conversationflow.Run{ID: t.id, Answer: t.plan.start.GetAssistantMessageId()}))
}

// keepMemory replaces the messages in memory, and saves what changed.
func (t *turn) keepMemory(next *conversationflow.Memory) {
	before := t.memory
	t.memory = next
	if !slices.Equal(before.History, next.History) {
		t.change.Set[historyPart] = js.Stringify(next.History)
	}
	for at, message := range next.Added {
		if at >= len(before.Added) || before.Added[at] != message {
			t.change.Set[memoryPart(at)] = js.Stringify(message)
		}
	}
	for at := len(next.Added); at < len(before.Added); at++ {
		delete(t.change.Set, memoryPart(at))
		if t.claim.Parts[memoryPart(at)] != nil {
			t.change.Delete = append(t.change.Delete, memoryPart(at))
		}
	}
}

// forget goes on with the rows, as the run did that the previous engine started
// for a decision. What was not stored is gone from then on.
func (t *turn) forget() {
	if t.memory == nil {
		return
	}
	t.memory, t.Reread = nil, true
	t.drop(historyPart, memoryPrefix)
}

// drop removes the saved parts whose names begin like this.
func (t *turn) drop(prefixes ...string) {
	dropped := func(part string) bool {
		return slices.ContainsFunc(prefixes, func(prefix string) bool { return strings.HasPrefix(part, prefix) })
	}
	for part := range t.claim.Parts {
		if dropped(part) {
			t.change.Delete = append(t.change.Delete, part)
		}
	}
	maps.DeleteFunc(t.change.Set, func(part string, _ []byte) bool { return dropped(part) })
}

func memoryPart(i int) string { return fmt.Sprintf("%s%08d", memoryPrefix, i) }

func rowPart(i int) string { return fmt.Sprintf("%s%08d", rowPrefix, i) }

// put adds a row to the conversation, or replaces it, and saves it with the
// next change. The next request shows it as a reader of the database sees it.
func (t *turn) put(row object) {
	row = store.KeptRow(row)
	before := len(t.talk.Rows)
	t.talk.Put(row)
	at := before
	if len(t.talk.Rows) == before {
		at = slices.IndexFunc(t.talk.Rows, func(r any) bool { return obj(r).Get("id") == row.Get("id") })
	}
	t.change.Set[rowPart(at)] = js.Stringify(row)
	t.touched(at, str(row.Get("id")))
}

// settleRow changes a tool row, which can belong to an earlier turn.
func (t *turn) settleRow(id string, change object) {
	change = store.KeptRow(change)
	for _, row := range t.talk.Rows {
		if obj(row).Get("id") == id {
			t.put(obj(row).Clone().Assign(change))
			return
		}
	}
	t.talk.Settle(id, change)
	t.touched(-1, id)
	t.change.Set[fmt.Sprintf("%s%08d", fixPrefix, t.Fixes)] = js.Stringify(js.Obj("id", id, "change", change))
	t.Fixes++
}

// rebase replaces the conversation by one with a summary.
func (t *turn) rebase(messages []any) {
	t.talk.Base, t.talk.Rows = messages, nil
	t.drop(rowPrefix, fixPrefix)
	t.change.Set[basePart] = js.Stringify(messages)
	t.Fixes = 0
}

func (t *turn) write(w write) { t.writes = append(t.writes, w) }

// keepDecisions saves the decisions that wait and removes the others.
func (t *turn) keepDecisions() {
	waiting := map[string]bool{}
	for _, one := range t.Decisions {
		waiting[one.Part] = true
		if t.claim.Parts[one.Part] == nil {
			t.change.Set[one.Part] = one.body
		}
	}
	for part := range t.claim.Parts {
		if strings.HasPrefix(part, decisionPrefix) && !waiting[part] {
			t.change.Delete = append(t.change.Delete, part)
		}
	}
	maps.DeleteFunc(t.change.Set, func(part string, _ []byte) bool {
		return strings.HasPrefix(part, decisionPrefix) && !waiting[part]
	})
}

func (t *turn) freshChange() { t.change = state.Change{Set: map[string][]byte{}} }

// saved follows a successful save.
func (t *turn) saved() {
	if t.record != nil && t.claim.Untraced {
		t.Metrics.TraceGap()
	}
	if t.record != nil {
		t.record.Saved(!t.claim.Untraced)
	}
	t.freshChange()
}

// prepare completes the change with the state itself. Last is recorded only
// when it is saved.
func (t *turn) prepare(last ...Part) error {
	if t.record != nil {
		t.change.Trace = t.record.Pending(last...)
	}
	encoded, err := marshal(&t.turnState)
	if err != nil {
		return err
	}
	t.change.Set[statePart] = encoded
	t.keepDecisions()
	if len(t.writes) > 0 {
		if t.change.Set[writesPart], err = marshal(t.writes); err != nil {
			return err
		}
	} else if t.claim.Parts[writesPart] != nil {
		t.change.Delete = append(t.change.Delete, writesPart)
	}
	return nil
}

// save makes the decided change permanent and then writes it to the database.
// With current set it fails with ledger.ErrAhead when a signal arrived that the
// decision has not seen; nothing changed then. Last is recorded only when it
// succeeds.
func (t *turn) save(ctx context.Context, current bool, last ...Part) error {
	if err := t.prepare(last...); err != nil {
		return err
	}
	t.change.Current = current
	if err := t.claim.Save(ctx, t.change); err != nil {
		return err
	}
	if len(t.change.Events) > 0 {
		nudge(t.outbox)
	}
	t.saved()
	return t.flush(ctx)
}

// flush makes the database changes that were saved. A database that does not
// answer is asked again for as long as the turn is ours.
func (t *turn) flush(ctx context.Context) error {
	for len(t.writes) > 0 {
		if err := t.insist(ctx, func(ctx context.Context) error { return t.writes[0].apply(ctx, t.Store, t.row) }); err != nil {
			return &blockedError{err}
		}
		t.writes = t.writes[1:]
	}
	t.showTold()
	return nil
}

// insist repeats what fails for a reason that passes. An error inside of the
// database may also stay, so after some tries it counts like a crash, and the turn
// is tried again later.
func (t *turn) insist(ctx context.Context, try func(context.Context) error) error {
	const internalTries = 4
	tries := 0
	for wait := 100 * time.Millisecond; ; wait = min(2*wait, 5*time.Second) {
		attempt, cancel := context.WithTimeout(ctx, 30*time.Second)
		err := try(attempt)
		cancel()
		var ended *store.EndedError
		tries++
		again := store.Temporary(err) || store.Internal(err) && tries < internalTries
		if err == nil || errors.Is(err, state.ErrLost) || errors.As(err, &ended) || !again || refusedForGood(err) {
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		t.log.Warn("database change failed, trying again", "error", store.Loggable(err))
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
	}
}

// refusedForGood reports an answer of the host that asking again cannot change.
func refusedForGood(err error) bool {
	switch connect.CodeOf(err) {
	case connect.CodeInvalidArgument, connect.CodeNotFound, connect.CodePermissionDenied, connect.CodeFailedPrecondition, connect.CodeUnimplemented:
		return true
	}
	return false
}

// restore reads where the turn is, and what it still owes the database.
func (t *turn) restore() error {
	if saved := t.claim.Parts[statePart]; saved != nil {
		if err := unmarshal(saved, &t.turnState); err != nil {
			return err
		}
	}
	for i := range t.Decisions {
		one := &t.Decisions[i]
		if one.body = t.claim.Parts[one.Part]; one.body == nil && !t.incomplete {
			return errors.New("a decision is gone")
		}
	}
	if saved := t.claim.Parts[lastPart]; saved != nil {
		last, err := js.Parse(string(saved))
		if err != nil {
			return err
		}
		t.last = obj(last)
	}
	if saved := t.claim.Parts[writesPart]; saved != nil {
		return unmarshal(saved, &t.writes)
	}
	return nil
}

// restoreTalk reads the saved parts of the conversation. In this order: base,
// fixes, history, memory, rows.
func (t *turn) restoreTalk() error {
	for _, name := range slices.Sorted(maps.Keys(t.claim.Parts)) {
		inMemory := name == historyPart || strings.HasPrefix(name, memoryPrefix)
		if name != basePart && !strings.HasPrefix(name, rowPrefix) && !strings.HasPrefix(name, fixPrefix) && !inMemory {
			continue
		}
		value, err := js.Parse(string(t.claim.Parts[name]))
		if err != nil {
			return err
		}
		switch {
		case name == basePart:
			t.talk.Base = list(value)
		case name == historyPart:
			t.memory = &conversationflow.Memory{History: list(value)}
		case inMemory:
			if t.memory == nil {
				continue // The summary of an older worker took their place.
			}
			t.memory.Added = append(t.memory.Added, value)
		case strings.HasPrefix(name, fixPrefix):
			t.talk.Settle(str(obj(value).Get("id")), obj(obj(value).Get("change")))
		default:
			t.talk.Rows = append(t.talk.Rows, value)
		}
	}
	// Workers from before this one saved no messages, only rows.
	if t.memory != nil && slices.ContainsFunc(t.talk.Rows, func(row any) bool {
		return obj(row).Get("role") == "assistant" && t.memory.Find(str(obj(row).Get("id"))) == nil
	}) {
		t.forget()
	}
	return nil
}

func marshal(value any) ([]byte, error) { return json.Marshal(value) }

func unmarshal(text []byte, value any) error { return json.Unmarshal(text, value) }

func isoTime(at time.Time) string { return js.ISOString(float64(at.UnixMilli())) }

func orElse[T comparable](a, b T) T { return cmp.Or(a, b) }
