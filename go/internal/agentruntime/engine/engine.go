// Package engine runs turns. A turn is one goroutine that asks the model,
// carries out the tools it wants and stores the result, step by step. The
// ledger holds its state between steps, so that another worker can go on, and
// the store writes the rows people see.
package engine

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"log/slog"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/metrics"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// Store writes the business records. *store.Store is the real one.
type Store interface {
	Claim(ctx context.Context, id string, epoch int64) (store.Turn, error)
	Heartbeat(ctx context.Context, t store.Turn) error
	OpenAnswer(ctx context.Context, t store.Turn, a store.NewAnswer, p *store.Progress) error
	SaveAnswer(ctx context.Context, t store.Turn, a store.Answer, p *store.Progress) error
	DropAnswer(ctx context.Context, t store.Turn, id string) error
	OpenTools(ctx context.Context, t store.Turn, parent string, tools []store.NewTool) error
	FinishTool(ctx context.Context, t store.Turn, r store.ToolOutcome, p store.Progress) error
	AddUserMessages(ctx context.Context, t store.Turn, messages []store.UserMessage) error
	Decide(ctx context.Context, t store.Turn, d store.Decision) error
	// Summaries are those that messages with these IDs belong to.
	Summaries(ctx context.Context, t store.Turn, ids []string) ([]store.Summary, error)
	OpenGroup(ctx context.Context, t store.Turn, g store.Group) error
	FinishGroup(ctx context.Context, t store.Turn, id, summary string, sources []string) error
	DropGroup(ctx context.Context, t store.Turn, id string) error
	Park(ctx context.Context, t store.Turn, status string, at time.Time, totals store.Totals) error
	Finish(ctx context.Context, t store.Turn, end store.End) (rev int64, err error)
	Remains(ctx context.Context, id string) (*store.Remains, error)
}

// Host is LobeHub Server: it runs tools and is told what became of a turn.
type Host interface {
	ExecuteTool(ctx context.Context, request *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error
	OnTurnEvent(ctx context.Context, event *agentruntimev1.TurnEvent) error
	// RelayModelCall has a device of the user call a model. The call ends with
	// ctx.
	RelayModelCall(ctx context.Context, request *agentruntimev1.RelayModelCallRequest, receive func(*agentruntimev1.RelayModelCallEvent) error) error
}

// Request is one attempt to call a model.
type Request struct {
	Turn, LLMCall string
	// Step of the turn, from 1.
	Step  int
	Start *agentruntimev1.StartRequest
	Route *agentruntimev1.ModelRoute
	// Model is the name of the model as people know it. The route can lead to
	// another one.
	Model   string
	Payload *js.Object
	// Activations places tools that joined during the run, or is nil.
	Activations *js.Object
	// Attempt counts from 1.
	Attempt, MaxAttempts int
	StartedAt            time.Time
	// Summary marks a request for a summary, Closing the last answer of a run
	// that reached its limit.
	Summary, Closing bool
	// Sent is told the body of every request before it leaves, unless it is nil.
	Sent func(body []byte)
	// Asked is told whether the model was asked for one document, unless it is nil.
	Asked func(document bool)
}

// Models sends requests to models. The error of a call that failed upstream is
// a *provider.Failure. The completion then holds what arrived, and is nil when
// the request was refused.
type Models interface {
	Call(ctx context.Context, request *Request, emit func(modelruntime.Event) error) (*modelruntime.Completion, error)
}

// Tools runs the calls whose executor is not the host, for example on a device.
type Tools interface {
	ExecuteTool(ctx context.Context, request *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error
}

// Access reads what the people of a turn may use now.
type Access interface {
	// Allowed reports why the turn may not go on, or nothing.
	Allowed(ctx context.Context, start *agentruntimev1.StartRequest) (*store.Denied, error)
	// OwnerDenied reports why the account of the turn may not be used, or nothing.
	OwnerDenied(ctx context.Context, start *agentruntimev1.StartRequest) *store.Denied
}

// Sources judges what a conversation may still read by itself, where the turn
// leaves that to this engine. *store.Store is the real one.
type Sources interface {
	// JudgeSources also says which sources it cannot tell about.
	JudgeSources(ctx context.Context, by store.Reader, sources []string) store.Judgement
	// HeldDocuments returns which ids are documents of the agent, with their
	// bindings.
	HeldDocuments(ctx context.Context, by store.Reader, ids []string) (map[string][]string, error)
	// DeletedSources returns which of the sources nobody can read any more.
	DeletedSources(ctx context.Context, sources []string) ([]string, error)
	// UnusedDocuments returns which bindings no request can have shown, and whether
	// that can be told.
	UnusedDocuments(ctx context.Context, by store.Reader, in store.Snapshots) (unused []string, known bool, err error)
}

// Snapshots keeps what context each request added, by user and answer.
type Snapshots interface {
	Load(ctx context.Context, user string, ids []string) (map[string]*js.Object, error)
	// Commit stores a snapshot unless the answer has one, and returns the one
	// that counts.
	Commit(ctx context.Context, user, id string, snapshot *js.Object) (*js.Object, error)
	// Replace overwrites a snapshot that is still stored.
	Replace(ctx context.Context, user, id string, snapshot *js.Object) error
}

// Viewer shows a running turn. It must not block.
type Viewer interface {
	Show(turn string, update Update)
	// Settle returns once those who watch know that a turn ended.
	Settle(ctx context.Context, ended *agentruntimev1.TurnEvent) error
}

// Update is something people who watch a turn see. Its kinds are those of the
// previous engine's stream, and these:
//   - claimed: this worker has the turn. Data is a *Claimed.
//   - parked, resumed: Data has the status.
//   - tool_execute: a browser may claim a call.
//   - tool_input_required: a call needs an answer.
//   - ended: Data is the *agentruntimev1.TurnEvent the host gets.
//   - left: nothing more comes from this worker.
type Update struct {
	Kind string
	// Answer is the message it belongs to, Call the model request.
	Answer, Call string
	// Relay names the call for the client whose device answers it. Older ones
	// leave out what they show already.
	Relay string
	Step  int
	Data  any
}

// Row is a row that a turn adds to the conversation.
type Row struct {
	Turn string
	// ID is the one the engine derived.
	ID string
	// Role is assistant, tool, user or compressedGroup.
	Role string
	// Answer is the reply that made a call, Call the ID the model gave it.
	Answer, Call string
}

// Awaited is a call that a turn waits for. Row is its message.
type Awaited struct{ Dispatch, Row, Executor string }

// Claimed describes a turn that begins here or goes on here.
type Claimed struct {
	Start *agentruntimev1.StartRequest
	Epoch uint64
	// Open are the calls that already wait for a browser, as the updates that
	// announced them, with their kind.
	Open []*js.Object
}

type Config struct {
	// Slots is how many turns run here at once.
	Slots int
	// Memory lets fewer run when they take much. Without Memory.Used only their
	// number counts.
	Memory Memory
	// Outage is how long the host may be out of reach while it runs a call, 10
	// minutes by default.
	Outage time.Duration
	// Recheck is how often a long reply looks whether its people still may, 90
	// seconds unless it is set.
	Recheck time.Duration
	// LargeStates is how many bytes the states of several large turns may have
	// together, or 0 for any number. A larger one runs without another beside it.
	LargeStates int
	// Patience is how long people wait for a model before they are told, by
	// default that of LobeHub Server.
	Patience Patience
	Store    Store
	Host     Host
	Device   Tools
	Models   Models
	Access   Access
	// Sources is nil where the host judges all sources.
	Sources   Sources
	Snapshots Snapshots
	Viewer    Viewer
	Recorder  Recorder
	Names     agentruntime.ToolNames
	Log       *slog.Logger
	// Metrics counts what happens here, unless it is nil.
	Metrics *metrics.Metrics
	Now     func() time.Time
	NewID   func() string
	// Mark returns 24 random hexadecimal digits.
	Mark func() string

	// What follows lets internal/parity/replay run a turn from a recording. A service
	// leaves it out.

	// RowID replaces the ID of a new row.
	RowID func(Row) string
	// Idle is told when a turn waits for these calls and starts no others, once
	// for every result. Without calls the turn is between two steps, and reads
	// its signals next. It returns true after it sent a signal.
	Idle func(turn string, open []Awaited) bool
	// After is time.After for the pause before a request is sent again.
	After func(time.Duration) <-chan time.Time
	// Recorded says that Models has the answers of the user's devices too, so
	// that none is asked.
	Recorded bool
}

// Engine runs the turns that the ledger hands out.
type Engine struct {
	Config
	*worker
	ledger *state.Ledger
}

func New(l *state.Ledger, c Config) *Engine {
	if c.Outage == 0 {
		c.Outage = outageTime
	}
	if c.Patience == (Patience{}) {
		c.Patience = normalPatience
	}
	if c.Recheck == 0 {
		c.Recheck = accessTime
	}
	c.Now = orFunc(c.Now, time.Now)
	c.NewID = orFunc(c.NewID, rand.Text)
	c.Mark = orFunc(c.Mark, func() string {
		var mark [12]byte
		_, _ = rand.Read(mark[:])
		return hex.EncodeToString(mark[:])
	})
	if c.After == nil {
		c.After = time.After
	}
	if c.Log == nil {
		c.Log = slog.Default()
	}
	return &Engine{Config: c, worker: newWorker(), ledger: l}
}

func orFunc[T any](own, common func() T) func() T {
	if own == nil {
		return common
	}
	return own
}

func (e *Engine) leaving() bool {
	select {
	case <-e.draining:
		return true
	default:
		return false
	}
}
