package engine

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/metrics"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/redisdb"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
	"github.com/lobehub/lobehub/go/pkg/testdb"
)

// world is a LobeHub with real stores around the engine, and a scripted model
// and host.
type world struct {
	t     *testing.T
	redis *redis.Client
	sql   *pgxpool.Pool
	// worker may do less in the database.
	worker  *pgxpool.Pool
	dep     string
	engines atomic.Int32

	mu sync.Mutex
	// replies answer the model requests in order, the last one again and again.
	replies  []reply
	requests []*Request
	// tools run the calls by API name.
	tools map[string]tool
	calls []*agentruntimev1.ExecuteToolRequest
	// devices answer the relayed requests in order, the last one again and again.
	devices []relayed
	relays  []*agentruntimev1.RelayModelCallRequest
	// quick leaves out the pauses before a request is sent again.
	quick  bool
	latest *Engine
	// events are what the host confirmed.
	events []*agentruntimev1.TurnEvent
	shown  []Update
	// pieces arrive before each reply.
	pieces []modelruntime.Event
	// during sends more of the answer, whenever it wants to.
	during func(receive func(modelruntime.Event) error)
	// look is asked while something is shown.
	look      func(Update)
	settled   []*agentruntimev1.TurnEvent
	refuses   func(*agentruntimev1.TurnEvent) error
	unsettled error

	// cut ends the worker before or after its nth change of the database.
	cut     int
	changes int
	power   func()
	// revive starts another worker after the cut.
	revive bool
	// everywhere counts what the worker asks others as well.
	everywhere bool

	denied *store.Denied
	// owner says why the account of the turn may not be used, ownerReads how often
	// that was asked.
	owner      *store.Denied
	ownerReads int
	allowing   func()
	revoked    []string
	images     []string
	refreshed  []object
	// looked are the questions of what changed without a call, answered by facts.
	looked []object
	facts  func(question object) (object, error)
	// absent says that no host answers this question of the engine.
	absent func(api string) bool
	// anchor says what a message that joins follows, or that nobody knows.
	anchor    func(asked int) (string, error)
	anchored  int
	noFiles   bool
	snapshots map[string]object
	// held are the documents of the agent that tools named, nil for a host from
	// before it was asked. named is what it was asked for.
	held  object
	named []any
	// deleted are the revoked sources nobody can read any more, nil for a host
	// from before it was asked. lost is what it was asked for.
	deleted []string
	lost    []any
	// judges answers about sources in the worker, nil for a worker that cannot.
	// checked is what the host was asked instead.
	judges  Sources
	checked []any

	// unused are the documents that a long snapshot need not list, nil for a host
	// from before it was asked. shortened is what it was asked for.
	unused    []any
	shortened []any

	recorder Recorder
	traced   func() bool
	// tryAgain is how long the turn waits after each crash, usually not at all.
	tryAgain []time.Duration
	// refuse is what the database says to the end of a turn, nil when it takes it.
	refuse func() error
	// outage is how long the host may be out of reach, 0 for as usual.
	outage time.Duration
	// patience is how long people wait before they are told, zero for as usual.
	patience Patience
	// recheck is how often a long reply looks whether its people still may.
	recheck time.Duration
	// memory decides how many turns a worker takes, by default only four.
	memory Memory
	// release is that of the workers.
	release string
	// objects is where large parts of the state go, nil for Redis.
	objects state.Objects

	numbers *observe.Registry
	counted *metrics.Metrics
	// lines is what the engines logged, as the service writes it.
	lines lines
}

type lines struct {
	mu   sync.Mutex
	text strings.Builder
}

func (l *lines) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.text.Write(p)
}

// both sends every record to the log of the test and to the lines.
type both []slog.Handler

func (b both) Enabled(context.Context, slog.Level) bool { return true }

func (b both) Handle(ctx context.Context, r slog.Record) error {
	for _, h := range b {
		if h.Enabled(ctx, r.Level) {
			_ = h.Handle(ctx, r)
		}
	}
	return nil
}

func (b both) WithAttrs(attrs []slog.Attr) slog.Handler {
	out := both{}
	for _, h := range b {
		out = append(out, h.WithAttrs(attrs))
	}
	return out
}

func (b both) WithGroup(string) slog.Handler { return b }

type (
	reply func(ctx context.Context, r *Request) (*modelruntime.Completion, error)
	tool  func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error

	relayed    func(ctx context.Context, r *agentruntimev1.RelayModelCallRequest, receive func(*agentruntimev1.RelayModelCallEvent) error) error
	completion = modelruntime.Completion
)

func newWorld(t *testing.T) *world {
	t.Helper()
	t.Parallel()
	w := &world{t: t, dep: "engine-" + strings.ToLower(rand.Text()), tools: map[string]tool{}, snapshots: map[string]object{}, tryAgain: []time.Duration{}}
	w.numbers = observe.NewRegistry(observe.Info{Service: "worker"})
	w.counted = metrics.New(w.numbers.Registerer())
	var err error
	w.redis, err = redisdb.Open(testredis.URL(t), w.dep, 32)
	w.ok(err)
	db := testdb.Open(t, "../store/grants.sql", "lobehub_agent_runtime")
	w.sql, w.worker = db.Owner, db.Service(t)
	t.Cleanup(func() { _ = w.redis.Close() })
	testredis.Clean(t, w.redis, w.dep)
	w.exec(`INSERT INTO users (id) VALUES ('u')`)
	w.exec(`INSERT INTO topics (id, user_id, status, metadata) VALUES ('tpc', 'u', 'running',
		'{"runningOperation":{"operationId":"op"},"turnBranch":{"id":"b","activeTurnId":"op","generation":1,"historyRev":4,"tailMessageId":"q"}}')`)
	w.exec(`INSERT INTO messages (id, role, content, user_id, topic_id) VALUES ('q', 'user', 'hi', 'u', 'tpc'), ('a1', 'assistant', '...', 'u', 'tpc')`)
	w.exec(`INSERT INTO agent_operations (id, user_id, topic_id, status, started_at, metadata) VALUES ('op', 'u', 'tpc', 'running', now(), '{"turn":{"generation":1}}')`)
	return w
}

func (w *world) ok(err error) {
	w.t.Helper()
	if err != nil {
		w.t.Fatal(err)
	}
}

func (w *world) exec(sql string, args ...any) {
	w.t.Helper()
	_, err := w.sql.Exec(context.Background(), sql, args...)
	w.ok(err)
}

// read returns one value as JSON.
func (w *world) read(sql string, args ...any) string {
	w.t.Helper()
	var out *string
	w.ok(w.sql.QueryRow(context.Background(), "SELECT to_jsonb(("+sql+"))::text", args...).Scan(&out))
	if out == nil {
		return "null"
	}
	return *out
}

func (w *world) is(want, sql string, args ...any) {
	w.t.Helper()
	var a, b any
	got := w.read(sql, args...)
	w.ok(json.Unmarshal([]byte(got), &a))
	w.ok(json.Unmarshal([]byte(want), &b))
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	if string(x) != string(y) {
		w.t.Fatalf("%s\ngot  %s\nwant %s", sql, x, y)
	}
}

func (w *world) Call(ctx context.Context, r *Request, receive func(modelruntime.Event) error) (*modelruntime.Completion, error) {
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	for _, piece := range w.pieces {
		if err := receive(piece); err != nil {
			return nil, err
		}
	}
	if w.during != nil {
		w.during(receive)
	}
	w.mu.Lock()
	next := w.replies[min(len(w.requests), len(w.replies)-1)]
	w.requests = append(w.requests, r)
	w.mu.Unlock()
	if r.Sent != nil {
		r.Sent(js.Stringify(r.Payload))
	}
	return next(ctx, r)
}

func (w *world) ExecuteTool(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
	if r.GetInternal() {
		if err := w.asked(ctx); err != nil {
			return err
		}
		if w.absent != nil && w.absent(r.GetApiName()) {
			return connect.NewError(connect.CodeUnavailable, errors.New("connection refused"))
		}
		return w.internal(r, receive)
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	w.mu.Lock()
	w.calls = append(w.calls, r)
	run := w.tools[r.GetApiName()]
	w.mu.Unlock()
	if run == nil {
		return connect.NewError(connect.CodeNotFound, errors.New("no tool "+r.GetApiName()))
	}
	return run(ctx, r, receive)
}

func (w *world) RelayModelCall(ctx context.Context, r *agentruntimev1.RelayModelCallRequest, receive func(*agentruntimev1.RelayModelCallEvent) error) error {
	w.mu.Lock()
	next := w.devices[min(len(w.relays), len(w.devices)-1)]
	w.relays = append(w.relays, r)
	w.mu.Unlock()
	return next(ctx, r, receive)
}

// free reports whether no turn holds the newest worker.
func (w *world) free() bool {
	w.latest.mu.Lock()
	defer w.latest.mu.Unlock()
	return len(w.latest.running) == 0
}

// internal is what the host does for the engine itself.
func (w *world) internal(r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	arguments, state := must(js.Parse(r.GetArgumentsJson())).(object), object(nil)
	switch r.GetApiName() {
	case "anchor_user_message":
		w.anchored++
		state = js.Obj()
		if w.anchor != nil {
			reply, err := w.anchor(w.anchored)
			if err != nil {
				return err
			}
			if reply == "" {
				return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{Content: "Unknown internal call"}}})
			}
			state.Set("parentId", reply)
		}
	case "check_context_sources":
		w.checked = append(w.checked, arguments.Get("ids"))
		out := []any{}
		for _, id := range list(arguments.Get("ids")) {
			if slices.Contains(w.revoked, str(id)) {
				out = append(out, id)
			}
		}
		state = js.Obj("revoked", out)
	case "find_deleted_sources":
		w.lost = append(w.lost, arguments.Get("ids"))
		if w.deleted == nil {
			return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{Content: "Unknown internal call"}}})
		}
		state = js.Obj("deleted", anys(w.deleted))
	case "find_held_documents":
		w.named = append(w.named, arguments.Get("ids"))
		if w.held == nil {
			return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{Content: "Unknown internal call"}}})
		}
		state = js.Obj("held", w.held)
	case "find_unused_document_sources":
		w.shortened = append(w.shortened, arguments.Get("ids"))
		if w.unused == nil {
			return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{Content: "Unknown internal call"}}})
		}
		state = js.Obj("unused", w.unused)
	case "look_again":
		w.looked = append(w.looked, arguments)
		patch, err := w.facts(arguments)
		if err != nil {
			return err
		}
		state = js.Obj("materialsPatch", js.Coalesce(objectOrNil(patch), js.Undefined))
	case "refresh_materials":
		w.refreshed = append(w.refreshed, arguments)
		state = js.Obj("materialsPatch", js.Obj("toolRun", "merged"))
	case "save_generated_image":
		if w.noFiles {
			return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{Content: "no storage"}}})
		}
		w.images = append(w.images, str(arguments.Get("mimeType"))+" "+str(arguments.Get("data")))
		state = js.Obj("fileId", "f", "url", "https://files/"+str(arguments.Get("data")))
	}
	return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{Success: true, StateJson: string(js.Stringify(state))}}})
}

func (w *world) OnTurnEvent(_ context.Context, event *agentruntimev1.TurnEvent) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.refuses != nil {
		if err := w.refuses(event); err != nil {
			return err
		}
	}
	// An event can arrive again under its ID.
	if !slices.ContainsFunc(w.events, func(e *agentruntimev1.TurnEvent) bool { return e.GetEventId() == event.GetEventId() }) {
		w.events = append(w.events, event)
	}
	return nil
}

func (w *world) Allowed(ctx context.Context, _ *agentruntimev1.StartRequest) (*store.Denied, error) {
	if err := w.asked(ctx); err != nil {
		return nil, err
	}
	if w.allowing != nil {
		w.allowing()
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.denied, nil
}

func (w *world) OwnerDenied(context.Context, *agentruntimev1.StartRequest) *store.Denied {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.ownerReads++
	return w.owner
}

func (w *world) Load(_ context.Context, _ string, ids []string) (map[string]object, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	out := map[string]object{}
	for _, id := range ids {
		if one := w.snapshots[id]; one != nil {
			out[id] = one
		}
	}
	return out, nil
}

func (w *world) Commit(_ context.Context, _, id string, snapshot object) (object, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.snapshots[id] == nil {
		w.snapshots[id] = snapshot
	}
	return w.snapshots[id], nil
}

func (w *world) Replace(_ context.Context, _, id string, snapshot object) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.snapshots[id] != nil {
		w.snapshots[id] = snapshot
	}
	return nil
}

func (w *world) Show(_ string, u Update) {
	if w.look != nil {
		w.look(u)
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	w.shown = append(w.shown, u)
}

func (w *world) Settle(_ context.Context, ended *agentruntimev1.TurnEvent) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.settled = append(w.settled, ended)
	return w.unsettled
}

func (w *world) ledger(release string) *state.Ledger {
	return state.New(w.redis, state.Config{Deployment: w.dep, Worker: fmt.Sprintf("w%d", w.engines.Add(1)), Release: release, Objects: w.objects, Waits: w.tryAgain})
}

type testLog struct{ t *testing.T }

func (l testLog) Write(p []byte) (int, error) {
	l.t.Log(strings.TrimSpace(string(p)))
	return len(p), nil
}

// frail is a store whose worker can lose its power around a change.
type frail struct {
	Store
	w *world
}

func (f *frail) around(ctx context.Context, change func() error) error {
	if f.w.hit() {
		return ctx.Err()
	}
	err := change()
	if err == nil && f.w.hit() {
		return ctx.Err()
	}
	return err
}

// hit counts one more moment, and reports whether the power went off in it.
func (w *world) hit() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.changes++
	if w.changes != w.cut {
		return false
	}
	w.power()
	if w.revive {
		go w.engine()
	}
	return true
}

// asked is a moment in which the worker waits for somebody.
func (w *world) asked(ctx context.Context) error {
	if ctx.Err() == nil && w.everywhere {
		w.hit()
	}
	return ctx.Err()
}

func (f *frail) SaveAnswer(ctx context.Context, t store.Turn, a store.Answer, p *store.Progress) error {
	return f.around(ctx, func() error { return f.Store.SaveAnswer(ctx, t, a, p) })
}

func (f *frail) OpenAnswer(ctx context.Context, t store.Turn, a store.NewAnswer, p *store.Progress) error {
	return f.around(ctx, func() error { return f.Store.OpenAnswer(ctx, t, a, p) })
}

func (f *frail) OpenTools(ctx context.Context, t store.Turn, parent string, tools []store.NewTool) error {
	return f.around(ctx, func() error { return f.Store.OpenTools(ctx, t, parent, tools) })
}

func (f *frail) FinishTool(ctx context.Context, t store.Turn, r store.ToolOutcome, p store.Progress) error {
	return f.around(ctx, func() error { return f.Store.FinishTool(ctx, t, r, p) })
}

func (f *frail) Decide(ctx context.Context, t store.Turn, d store.Decision) error {
	return f.around(ctx, func() error { return f.Store.Decide(ctx, t, d) })
}

func (f *frail) Park(ctx context.Context, t store.Turn, status string, at time.Time, totals store.Totals) error {
	return f.around(ctx, func() error { return f.Store.Park(ctx, t, status, at, totals) })
}

func (f *frail) Finish(ctx context.Context, t store.Turn, end store.End) (rev int64, err error) {
	if f.w.refuse != nil {
		return 0, f.w.refuse()
	}
	err = f.around(ctx, func() error { rev, err = f.Store.Finish(ctx, t, end); return err })
	return rev, err
}

func (f *frail) Summaries(ctx context.Context, t store.Turn, ids []string) (found []store.Summary, err error) {
	err = f.around(ctx, func() error { found, err = f.Store.Summaries(ctx, t, ids); return err })
	return found, err
}

func (f *frail) OpenGroup(ctx context.Context, t store.Turn, g store.Group) error {
	return f.around(ctx, func() error { return f.Store.OpenGroup(ctx, t, g) })
}

func (f *frail) FinishGroup(ctx context.Context, t store.Turn, id, summary string, sources []string) error {
	return f.around(ctx, func() error { return f.Store.FinishGroup(ctx, t, id, summary, sources) })
}

// engine starts a worker. leave drains it, kill ends it like a power cut.
func (w *world) engine() (leave, kill func()) {
	var after func(time.Duration) <-chan time.Time
	if w.quick {
		after = func(time.Duration) <-chan time.Time { return time.After(0) }
	}
	e := New(w.ledger(w.release), Config{
		After: after,
		Slots: 4, Memory: w.memory, Store: &frail{store.New(w.worker), w}, Host: w, Device: w, Models: w, Access: w, Sources: w.judges, Snapshots: w, Viewer: w, Recorder: w.recorder,
		Outage: w.outage, Recheck: w.recheck, Patience: w.patience, Names: agentruntime.ToolNames{MaxLength: 64}, Mark: func() string { return "mark" },
		Metrics: w.counted, Log: slog.New(both{
			slog.NewTextHandler(testLog{w.t}, &slog.HandlerOptions{Level: slog.LevelWarn}), observe.NewLogger(&w.lines, observe.Info{Service: "worker"}).Handler(),
		}),
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	w.mu.Lock()
	w.power, w.latest = cancel, e
	w.mu.Unlock()
	go func() {
		e.Run(ctx)
		close(done)
	}()
	w.t.Cleanup(func() { cancel(); <-done })
	return func() { e.Drain(); <-done }, func() { cancel(); <-done }
}

const manifests = `[

	{"identifier":"files","meta":{"title":"Files"},"type":"builtin","api":[
		{"name":"read","description":"Reads","parameters":{"type":"object","properties":{"path":{"type":"string"}}}},
		{"name":"write","description":"Writes","parameters":{"type":"object","properties":{"path":{"type":"string"}}}},
		{"name":"remove","description":"Removes","humanIntervention":"required","parameters":{"type":"object","properties":{"path":{"type":"string"}}}}]}]`

func (w *world) request() *agentruntimev1.StartRequest {
	var all []json.RawMessage
	w.ok(json.Unmarshal([]byte(manifests), &all))
	definitions := []any{}
	for _, name := range []string{"read", "write", "remove"} {
		definitions = append(definitions, js.Obj("function", js.Obj("description", name, "name", "files____"+name+"____builtin", "parameters", js.Obj("type", "object", "properties", js.Obj())), "type", "function"))
	}
	return &agentruntimev1.StartRequest{
		TurnId: "op", UserMessageId: "q", AssistantMessageId: "a1",
		Scope: &agentruntimev1.TurnScope{UserId: "u", AgentId: "agt", TopicId: "tpc", BranchId: "b", HistoryRev: 4, Generation: 1},
		Context: &agentruntimev1.TurnContext{MaterialsJson: `{"input":{"systemRole":"Be brief.","messages":[{"id":"q","role":"user","content":"hi","createdAt":1767323045000,"updatedAt":1767323045000}]},
			"model":{"agent":{"chatConfig":{}},"facts":{"cards":[{"id":"m","providerId":"p","abilities":{"functionCall":true}}]}}}`},
		Toolset: &agentruntimev1.Toolset{
			Tools:           []*agentruntimev1.Tool{{Identifier: "files", ManifestJson: string(all[0]), Source: "builtin", Executor: "server"}},
			Repeatable:      []*agentruntimev1.RepeatableTool{{Identifier: "files", Apis: []string{"read"}}},
			DefinitionsJson: string(js.Stringify(definitions)), EnabledIds: []string{"files"},
		},
		Approval: &agentruntimev1.Approval{Mode: "manual"},
		Route:    &agentruntimev1.ModelRoute{Provider: "p", Model: "m", CardJson: `{"id":"m","providerId":"p","contextWindowTokens":100000}`},
	}
}

func (w *world) start(r *agentruntimev1.StartRequest) {
	w.t.Helper()
	if w.recorder != nil {
		r.Trace = &agentruntimev1.TracePolicy{Record: true, Prefix: "agent-traces/v1/" + strings.Repeat("0", 64) + "/" + digestOf(r.GetTurnId()) + "/"}
	}
	head, content, err := Divide(r)
	w.ok(err)
	_, err = w.ledger("").Start(context.Background(), state.Request{Turn: r.GetTurnId(), Owner: "tpc", Group: "u", Catalog: r.GetToolset().GetCatalogHash(), Start: head, Content: content})
	w.ok(err)
}

func (w *world) signal(id string, s *agentruntimev1.SignalRequest) {
	w.t.Helper()
	s = proto.CloneOf(s) // Tests that run at the same time may share it.
	s.SignalId = id
	if status := w.try(s); status != state.Accepted {
		w.t.Fatalf("signal %s: %v", id, status)
	}
}

// try sends a signal that the turn may not want any more.
func (w *world) try(s *agentruntimev1.SignalRequest) state.Status {
	w.t.Helper()
	s = proto.CloneOf(s)
	s.TurnId, s.SentAtMs = "op", time.Now().UnixMilli()
	body, err := proto.Marshal(s)
	w.ok(err)
	kind := state.Signal{Turn: "op", ID: s.GetSignalId(), Body: body, Subject: s.GetSignalId()}
	switch k := s.GetKind().(type) {
	case *agentruntimev1.SignalRequest_Stop:
		kind.Kind = state.Stop
	case *agentruntimev1.SignalRequest_SwitchModel:
		kind.Kind = state.Switch
	case *agentruntimev1.SignalRequest_Steer:
		kind.Kind, kind.Subject = state.Steer, k.Steer.GetId()
	case *agentruntimev1.SignalRequest_WithdrawSteer:
		kind.Kind, kind.Subject = state.Withdraw, k.WithdrawSteer.GetId()
	case *agentruntimev1.SignalRequest_FinishEarly:
		kind.Kind, kind.Subject = state.Early, k.FinishEarly.GetEntryId()
	case *agentruntimev1.SignalRequest_Decision:
		kind.Kind, kind.Subject = state.Decision, k.Decision.GetToolMessageId()
		if size := int(k.Decision.GetBatchSize()); size > 1 {
			kind.Batch, kind.Size = k.Decision.GetResolutionId(), size
		}
	case *agentruntimev1.SignalRequest_ToolResult:
		kind.Kind, kind.Subject = state.Result, k.ToolResult.GetDispatchId()
	case *agentruntimev1.SignalRequest_ClientReady:
		kind.Kind, kind.Subject = state.Ready, k.ClientReady.GetCallId()
	case *agentruntimev1.SignalRequest_ToolInput:
		kind.Kind, kind.Subject = state.Input, k.ToolInput.GetDispatchId()
	default:
		w.t.Fatalf("unexpected signal %T", k)
	}
	receipt, err := w.ledger("").Signal(context.Background(), kind)
	w.ok(err)
	return receipt.Status
}

func (w *world) until(what string, done func() bool) {
	w.t.Helper()
	for end := time.Now().Add(15 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		w.mu.Lock()
		ok := done()
		w.mu.Unlock()
		if ok {
			return
		}
	}
	w.t.Fatalf("no %s, events: %v", what, w.events)
}

// event waits for an event of some kind and returns it.
func event[T any](w *world, pick func(*agentruntimev1.TurnEvent) *T) (out *T) {
	w.t.Helper()
	w.until(fmt.Sprintf("%T", out), func() bool {
		for _, e := range w.events {
			if out = pick(e); out != nil {
				return true
			}
		}
		return false
	})
	return out
}

func (w *world) finished(status, reason string) *agentruntimev1.Finished {
	w.t.Helper()
	f := event(w, (*agentruntimev1.TurnEvent).GetFinished)
	if f.GetStatus() != status || f.GetReason() != reason {
		w.t.Fatalf("finished %v, want %s %s", f, status, reason)
	}
	w.is(fmt.Sprintf(`{"s":%q,"r":%q}`, status, reason), `SELECT jsonb_build_object('s', status, 'r', completion_reason) FROM agent_operations WHERE id = 'op'`)
	w.is("null", `SELECT metadata -> 'runningOperation' FROM topics WHERE id = 'tpc'`)
	return f
}

func says(text string, calls ...string) reply {
	return func(context.Context, *Request) (*modelruntime.Completion, error) {
		c := &modelruntime.Completion{Content: text, FinishReason: "stop", Usage: js.Obj("cost", 0.25, "totalInputTokens", 10.0, "totalOutputTokens", 5.0, "totalTokens", 15.0)}
		for i, call := range calls {
			name, arguments, _ := strings.Cut(call, " ")
			c.FinishReason = "tool_calls"
			c.ToolCalls = append(c.ToolCalls, js.Obj("function", js.Obj("arguments", arguments, "name", "files____"+name+"____builtin"), "id", fmt.Sprintf("call_%s_%d", name, i), "type", "function"))
		}
		return c, nil
	}
}

func gives(content string) tool {
	return func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{Content: content, Success: true}}})
	}
}

// sent is a request as "role: content" lines.
func (w *world) sent(n int) string {
	w.t.Helper()
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(w.requests) <= n {
		w.t.Fatalf("only %d requests", len(w.requests))
	}
	var out []string
	for _, m := range list(w.requests[n].Payload.Get("messages")) {
		text, _, _ := strings.Cut(js.ToString(obj(m).Get("content")), "\n\n<!-- SYSTEM CONTEXT")
		if strings.HasPrefix(text, "<runtime_context") {
			continue
		}
		text, _, _ = strings.Cut(text, "\n\nNative media")
		line := str(obj(m).Get("role")) + ": " + text
		if calls := list(obj(m).Get("tool_calls")); len(calls) > 0 {
			line += fmt.Sprintf(" +%d", len(calls))
		}
		out = append(out, line)
	}
	return strings.Join(out, "\n")
}

func (w *world) equal(got, want any) {
	w.t.Helper()
	if fmt.Sprint(got) != fmt.Sprint(want) {
		w.t.Fatalf("got  %v\nwant %v", got, want)
	}
}

func digestOf(id string) string {
	sum := sha256.Sum256([]byte(id))
	return hex.EncodeToString(sum[:])
}

// die ends the lease of the turn, as if its worker had been killed long ago.
func (w *world) die() {
	w.t.Helper()
	head := state.HeadKey(w.dep, "op")
	w.ok(w.redis.HSet(context.Background(), head, "leaseUntil", 0).Err())
	testredis.Due(w.t, w.redis, state.Lists(w.redis, w.dep).Key("due"), "due", head, "op", 1)
}

// rows is everything the turn left in the database, without the times.
func (w *world) rows() string {
	return w.read(`SELECT jsonb_build_object(
		'messages', (SELECT jsonb_agg(jsonb_build_object('id', m.id, 'role', role, 'content', content, 'parent', parent_id, 'group', message_group_id, 'tools', tools, 'error', m.error,
			'metadata', m.metadata, 'state', p.state, 'intervention', p.intervention, 'pluginError', p.error) ORDER BY m.id) FROM messages m LEFT JOIN message_plugins p USING (id)),
		'groups', (SELECT jsonb_agg(jsonb_build_object('id', id, 'content', content, 'type', type)) FROM message_groups),
		'operation', (SELECT jsonb_build_object('status', status, 'reason', completion_reason, 'llm', llm_calls, 'tools', tool_calls, 'steps', step_count, 'cost', total_cost, 'approvals', human_interventions) FROM agent_operations),
		'topic', (SELECT jsonb_build_object('status', status, 'usage', usage, 'branch', metadata -> 'turnBranch') FROM topics))`)
}

func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}

// long asks for a turn whose history has to be summarized first.
func (w *world) long(answer reply) *agentruntimev1.StartRequest {
	var messages []string
	w.exec(`DELETE FROM messages`)
	for i := range 24 {
		role := []string{"user", "assistant"}[i%2]
		text := fmt.Sprintf("%d %s", i, strings.Repeat("words and words ", 40))
		w.exec(`INSERT INTO messages (id, role, content, user_id, topic_id, created_at) VALUES ($1, $2, $3, 'u', 'tpc', now() - interval '1 hour' + $4 * interval '1 second')`, fmt.Sprintf("h%02d", i), role, text, i)
		messages = append(messages, fmt.Sprintf(`{"id":"h%02d","role":%q,"content":%q,"createdAt":%d,"updatedAt":%d}`, i, role, text, 1767323000000+i, 1767323000000+i))
	}
	w.exec(`INSERT INTO messages (id, role, content, user_id, topic_id) VALUES ('q', 'user', 'hi', 'u', 'tpc'), ('a1', 'assistant', '...', 'u', 'tpc')`)
	r := w.request()
	r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"messages":[`, `"messages":[`+strings.Join(messages, ",")+",", 1)
	r.Route.CardJson = `{"id":"m","providerId":"p","contextWindowTokens":3000}`
	r.Compression = &agentruntimev1.Compression{Enabled: true, SummaryRoute: &agentruntimev1.ModelRoute{Provider: "p", Model: "small", CardJson: `{"contextWindowTokens":100000}`}}
	w.replies = []reply{answer}
	return r
}

func child(state string) tool {
	return func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: &agentruntimev1.Deferred{Reason: "child", ChildTurnId: "op2", RequestJson: `{"state":` + state + `}`}}})
	}
}

func (w *world) childSays(state string) {
	w.t.Helper()
	w.signal("r", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{
		DispatchId: "a1/0", Content: "child says", Success: true, StateJson: state, MetadataJson: `{"mergeState":true}`,
	}}})
}
