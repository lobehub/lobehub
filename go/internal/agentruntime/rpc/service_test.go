package rpc

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/redis/go-redis/v9"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1/agentruntimev1connect"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/internal/agentruntime/stream"
	"github.com/lobehub/lobehub/go/internal/redisdb"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
)

type side struct {
	*Service
	hub    *stream.Hub
	client agentruntimev1connect.TurnServiceClient
}

type world struct {
	t   *testing.T
	db  *redis.Client
	dep string
}

func newWorld(t *testing.T) *world {
	t.Helper()
	t.Parallel()
	dep := "service-" + strings.ToLower(js.ToString(float64(time.Now().UnixNano()))) + strings.ToLower(t.Name())
	db, err := redisdb.Open(testredis.URL(t), dep, 8)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	testredis.Clean(t, db, dep)
	return &world{t, db, dep}
}

// side starts one process.
func (w *world) side(name string, change ...func(*Config)) *side {
	w.t.Helper()
	l := state.New(w.db, state.Config{Deployment: w.dep, Worker: name})
	hub := stream.New(stream.Config{})
	peers := NewPeers(w.db, w.dep, name, hub, slog.Default())
	ctx, cancel := context.WithCancel(context.Background())
	w.t.Cleanup(cancel)
	go peers.Run(ctx)
	snapshots := NewSnapshots(w.db, w.dep)
	config := Config{
		Ledger: l, Views: hub, Peers: peers, Snapshots: snapshots, MostStart: 1 << 20,
		Engine: engine.New(l, engine.Config{Snapshots: snapshots, Access: open{}, Names: agentruntime.ToolNames{MaxLength: 64}}),
	}
	for _, change := range change {
		change(&config)
	}
	s := New(config)
	s.closing = 300 * time.Millisecond
	mux := http.NewServeMux()
	s.Register(mux)
	server := httptest.NewServer(mux)
	w.t.Cleanup(server.Close)
	return &side{s, hub, agentruntimev1connect.NewTurnServiceClient(server.Client(), server.URL)}
}

type open struct{}

func (open) Allowed(context.Context, *agentruntimev1.StartRequest) (*store.Denied, error) {
	return nil, nil
}

func (open) OwnerDenied(context.Context, *agentruntimev1.StartRequest) *store.Denied { return nil }
func (open) Revoked(context.Context, *agentruntimev1.StartRequest, []string) ([]string, error) {
	return nil, nil
}

func request() *agentruntimev1.StartRequest {
	return &agentruntimev1.StartRequest{TurnId: "op", Scope: &agentruntimev1.TurnScope{UserId: "u", AgentId: "agt", TopicId: "tpc"}, Route: &agentruntimev1.ModelRoute{Provider: "p", Model: "m"}}
}

func (s *side) start(r *agentruntimev1.StartRequest) (string, error) {
	out, err := s.client.Start(context.Background(), r)
	if err != nil {
		return connect.CodeOf(err).String(), err
	}
	return fmt.Sprintf("duplicate=%v need=%v", out.GetDuplicate(), out.GetNeedCatalog()), nil
}

func (s *side) signal(id string, m *agentruntimev1.SignalRequest) (*agentruntimev1.SignalResponse, error) {
	if m.TurnId == "" {
		m.TurnId = "op"
	}
	m.SignalId, m.SentAtMs = id, time.Now().UnixNano()
	out, err := s.client.Signal(context.Background(), m)
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (w *world) equal(got, want any) {
	w.t.Helper()
	if fmt.Sprint(got) != fmt.Sprint(want) {
		w.t.Fatalf("got  %v\nwant %v", got, want)
	}
}

func (w *world) ok(err error) {
	w.t.Helper()
	if err != nil {
		w.t.Fatal(err)
	}
}

func TestStart(t *testing.T) {
	w := newWorld(t)
	s := w.side("a")
	catalog := `{"files":{"identifier":"files"}}`
	sum := sha256.Sum256([]byte(catalog))
	hash := hex.EncodeToString(sum[:])
	with := func(change func(*agentruntimev1.StartRequest)) string {
		r := request()
		r.Toolset = &agentruntimev1.Toolset{CatalogHash: hash}
		change(r)
		out, _ := s.start(r)
		return out
	}
	w.equal(with(func(*agentruntimev1.StartRequest) {}), "duplicate=false need=true")
	view, err := s.Ledger.Inspect(t.Context(), "op")
	w.ok(err)
	if view != nil {
		t.Fatal("accepted without a catalog")
	}
	w.equal(with(func(r *agentruntimev1.StartRequest) { r.Toolset.CatalogJson = catalog + " " }), "invalid_argument")
	w.equal(with(func(r *agentruntimev1.StartRequest) { r.Toolset.CatalogJson = catalog }), "duplicate=false need=false")
	w.equal(with(func(r *agentruntimev1.StartRequest) { r.UserMessageId = "collected again" }), "duplicate=true need=false")
	w.equal(with(func(r *agentruntimev1.StartRequest) { r.Scope.TopicId = "other" }), "already_exists")
	w.equal(with(func(r *agentruntimev1.StartRequest) { r.Features = []string{"steer_during_answer"} }), "failed_precondition")
	w.equal(with(func(r *agentruntimev1.StartRequest) { r.Scope.UserId = "" }), "invalid_argument")
	w.equal(with(func(r *agentruntimev1.StartRequest) {
		r.Context = &agentruntimev1.TurnContext{MaterialsJson: strings.Repeat("x", 2<<20)}
	}), "resource_exhausted")
	claim, _, err := s.Ledger.Next(t.Context(), state.Room{})
	w.ok(err)
	w.ok(claim.Open(t.Context()))
	if strings.Contains(string(claim.Parts[state.StartPart])+string(claim.Parts[state.ContentPart]), "identifier") {
		t.Fatal("the catalog is stored with the turn")
	}
}

func decision(card, kind, resolution string, size uint32) *agentruntimev1.SignalRequest {
	return &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{Kind: kind, ToolMessageId: card, ResolutionId: resolution, BatchSize: size}}}
}

func TestSignal(t *testing.T) {
	w := newWorld(t)
	s := w.side("a")
	status := func(id string, m *agentruntimev1.SignalRequest) string {
		out, err := s.signal(id, m)
		if err != nil {
			return connect.CodeOf(err).String()
		}
		return strings.TrimPrefix(out.GetStatus().String(), "SIGNAL_STATUS_") + out.GetCurrentJson()
	}
	stop := &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{}}}
	w.equal(status("s", stop), "not_found")
	_, err := s.start(request())
	w.ok(err)
	// The same decision, sent again by a page that was reloaded.
	w.equal(status("d1", decision("t1", "approve", "r1", 0)), "ACCEPTED")
	w.equal(status("d1", decision("t1", "approve", "r1", 0)), "DUPLICATE")
	w.equal(status("d2", decision("t1", "approve", "r1", 0)), "DUPLICATE")
	// Sent again, it brings a plan that was worked out anew.
	repeated := decision("t1", "approve", "r1", 0)
	for _, prompt := range []string{"{}", `{"input":{}}`} {
		repeated.GetDecision().Plan = &agentruntimev1.Plan{MaterialsJson: prompt, Route: &agentruntimev1.ModelRoute{Provider: "p", Model: "m"}}
		w.equal(status("d1", repeated), "DUPLICATE")
		w.equal(status("d2", repeated), "DUPLICATE")
	}
	w.equal(status("d3", decision("t1", "reject", "r2", 0)), `CONFLICT{"conflict":"decision:t1"}`)
	w.equal(status("d4", decision("t2", "approve", "r3", 2)), "ACCEPTED")
	w.equal(status("d5", decision("t2", "approve", "r4", 0)), "ACCEPTED")
	// What the engine could not read is refused.
	route := &agentruntimev1.ModelRoute{Provider: "p", Model: "m"}
	planned := func(next *agentruntimev1.Plan) *agentruntimev1.SignalRequest {
		m := decision("t3", "approve", "r", 0)
		m.GetDecision().Plan = next
		return m
	}
	for i, bad := range []*agentruntimev1.SignalRequest{
		{}, decision("", "approve", "r", 0), decision("t3", "maybe", "r", 0), decision("t3", "answer", "r", 0), decision("t3", "approve", "", 2),
		planned(&agentruntimev1.Plan{}), planned(&agentruntimev1.Plan{Route: route, MaterialsJson: "[]"}), planned(&agentruntimev1.Plan{Route: route, Toolset: &agentruntimev1.Toolset{DefinitionsJson: "{}"}}),
		planned(&agentruntimev1.Plan{Route: route, Toolset: &agentruntimev1.Toolset{CatalogHash: "x"}}), planned(&agentruntimev1.Plan{Route: route, Toolset: &agentruntimev1.Toolset{Tools: []*agentruntimev1.Tool{{Identifier: "x"}}}}),
		{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{DispatchId: "d", MaterialsPatchJson: "[1]"}}},
		{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{DispatchId: "d", StateJson: "{"}}},
		{Kind: &agentruntimev1.SignalRequest_SwitchModel{SwitchModel: &agentruntimev1.SwitchModel{Route: &agentruntimev1.ModelRoute{Provider: "p"}}}},
		{Kind: &agentruntimev1.SignalRequest_ClaimClientTool{ClaimClientTool: &agentruntimev1.ClaimClientTool{DispatchId: "d"}}},
		{Kind: &agentruntimev1.SignalRequest_ClientReady{ClientReady: &agentruntimev1.ClientReady{LlmExecutorJson: "{}"}}},
		{Kind: &agentruntimev1.SignalRequest_ClientReady{ClientReady: &agentruntimev1.ClientReady{CallId: "c", LlmExecutorJson: "[]"}}},
	} {
		if got := status(fmt.Sprint("bad", i), bad); got != "invalid_argument" {
			t.Errorf("%d: %s", i, got)
		}
	}
	steer := &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Steer{Steer: &agentruntimev1.Steer{Id: "x", Text: "look here"}}}
	w.equal(status("p1", steer), "ACCEPTED")
	steer.GetSteer().Id, steer.GetSteer().Queued = "y", state.SteerLimit
	w.equal(status("p2", steer), "FULL")

	// A browser gets a tool once.
	claim, _, err := s.Ledger.Next(t.Context(), state.Room{})
	w.ok(err)
	w.ok(claim.Save(t.Context(), state.Change{Open: []state.Dispatch{{ID: "c1", Executor: "client"}}}))
	tool := func(client string) *agentruntimev1.SignalRequest {
		return &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ClaimClientTool{ClaimClientTool: &agentruntimev1.ClaimClientTool{DispatchId: "c1", ClientId: client}}}
	}
	first, err := s.signal("k1", tool("one"))
	w.ok(err)
	again, err := s.signal("k2", tool("one"))
	w.ok(err)
	if first.GetGrant() == "" || first.GetGrant() != again.GetGrant() {
		t.Fatal(first, again)
	}
	w.equal(status("k3", tool("two")), `CONFLICT{"conflict":"claimed"}`)
	result := &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{DispatchId: "c1"}}}
	w.equal(status("k4", result), `CONFLICT{"conflict":"grant"}`)
	result.GetToolResult().Grant = first.GetGrant()
	w.equal(status("k5", result), "ACCEPTED")

	// The result is being stored: wait, and then the conversation is free.
	signals, err := claim.Signals(t.Context())
	w.ok(err)
	w.equal(len(signals) > 0, true)
	w.ok(claim.Seal(t.Context(), state.Change{}))
	w.equal(status("late1", stop), "unavailable")
	s.closing = 10 * time.Second
	go func() {
		time.Sleep(100 * time.Millisecond)
		_ = claim.Finish(context.Background(), []byte("finished"))
	}()
	w.equal(status("late2", stop), "TURN_ENDED")
	result.GetToolResult().DispatchId = "c2"
	w.equal(status("late3", result), `TURN_ENDED{"content":"`+engine.UnknownOutcome+`"}`)
}

func TestGetView(t *testing.T) {
	w := newWorld(t)
	a, b := w.side("a"), w.side("b")
	read := func(s *side, who string, after uint64) *agentruntimev1.GetViewResponse {
		t.Helper()
		out, err := s.client.GetView(t.Context(), &agentruntimev1.GetViewRequest{TurnId: "op", Visibility: who, AfterViewSeq: after})
		w.ok(err)
		return out
	}
	if read(a, "owner", 0).GetFound() {
		t.Fatal("found nothing")
	}
	r := request()
	_, err := a.start(r)
	w.ok(err)
	if v := read(b, "owner", 0); v.GetPhase() != "queued" || !v.GetFound() {
		t.Fatal(v)
	}
	claim, _, err := a.Ledger.Next(t.Context(), state.Room{})
	w.ok(err)
	a.hub.Show("op", engine.Update{Kind: "claimed", Data: &engine.Claimed{Start: r, Epoch: claim.Epoch}})
	a.hub.Show("op", engine.Update{Kind: "stream_start", Call: "c", Answer: "m1", Data: js.Obj("model", "secret-model")})
	// The other process has to ask, once it listens.
	deadline := time.Now().Add(5 * time.Second)
	for n := 0; n == 0 && time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		counts, _ := w.db.PubSubNumSub(t.Context(), b.Peers.channel("a"), b.Peers.channel("b")).Result()
		if counts[b.Peers.channel("a")] > 0 && counts[b.Peers.channel("b")] > 0 {
			n = 1
		}
	}
	for _, s := range []*side{a, b} {
		v := read(s, "owner", 0)
		if v.GetPhase() != "running" || v.GetEpoch() != 1 || v.GetViewSeq() == 0 || !strings.Contains(v.GetViewJson(), "secret-model") {
			t.Fatal(v)
		}
		if again := read(s, "owner", v.GetViewSeq()); again.GetViewJson() != "" || !again.GetFound() {
			t.Fatal(again)
		}
		if v = read(s, "visitor", 0); strings.Contains(v.GetViewJson(), "secret-model") || !strings.Contains(v.GetViewJson(), "m1") {
			t.Fatal(v)
		}
	}
	a.hub.Show("op", engine.Update{Kind: "left"})
	w.ok(claim.Release(t.Context(), 0, false))
	if v := read(b, "owner", 0); !v.GetFound() || v.GetEpoch() != 1 {
		t.Fatal(v)
	}
	if _, err = a.client.GetView(t.Context(), &agentruntimev1.GetViewRequest{TurnId: "op", Visibility: "everybody"}); connect.CodeOf(err) != connect.CodeInvalidArgument {
		t.Fatal(err)
	}
}

// A worker that just took a waiting turn has shown nothing yet. A window that
// read "waiting" then would take what this worker shows for old news.
func TestAViewOfAWaitThatIsOver(t *testing.T) {
	w := newWorld(t)
	a := w.side("a")
	status := func() string {
		t.Helper()
		out, err := a.client.GetView(t.Context(), &agentruntimev1.GetViewRequest{TurnId: "op", Visibility: "owner"})
		w.ok(err)
		shown, err := js.Parse(out.GetViewJson())
		w.ok(err)
		return fmt.Sprintf("%v %s %d %d", js.AsObject(shown).Get("status"), out.GetPhase(), out.GetEpoch(), out.GetViewSeq())
	}
	_, err := a.start(request())
	w.ok(err)
	claim, _, err := a.Ledger.Next(t.Context(), state.Room{})
	w.ok(err)
	w.ok(claim.Open(t.Context()))
	waits := state.Change{Set: map[string][]byte{engine.StatePart: []byte(`{"waiting":{"id":"w","status":"waiting_for_client"}}`)}}
	w.ok(claim.Enter(t.Context(), "w", time.Time{}, waits))
	w.equal(status(), "waiting running 1 0")
	w.ok(claim.Wait(t.Context()))
	w.equal(status(), "waiting parked 1 0")

	_, err = a.signal("stop", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{Reason: "user"}}})
	w.ok(err)
	_, _, err = a.Ledger.Next(t.Context(), state.Room{})
	w.ok(err)
	w.equal(status(), "running running 2 0")
}

// uncounted hides who received a message, as a cluster does: PUBLISH counts only
// the subscribers on the node that took it.
type uncounted struct{}

func (uncounted) DialHook(next redis.DialHook) redis.DialHook { return next }

func (uncounted) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error {
		err := next(ctx, cmd)
		if n, ok := cmd.(*redis.IntCmd); ok && cmd.Name() == "publish" {
			n.SetVal(0)
		}
		return err
	}
}

func (uncounted) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return next
}

type written struct{}

func (written) Read(turn, _ string, _ uint64) *agentruntimev1.GetViewResponse {
	return &agentruntimev1.GetViewResponse{Found: turn == "op", ViewJson: `{"text":"being written"}`}
}

func TestAskDoesNotNeedTheCountOfReceivers(t *testing.T) {
	w := newWorld(t)
	w.db.AddHook(uncounted{})
	a, b := NewPeers(w.db, w.dep, "a", written{}, slog.Default()), NewPeers(w.db, w.dep, "b", written{}, slog.Default())
	go a.Run(t.Context())
	go b.Run(t.Context())
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		counts, _ := w.db.PubSubNumSub(t.Context(), a.channel("a"), a.channel("b")).Result()
		if counts[a.channel("a")] > 0 && counts[a.channel("b")] > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the workers do not listen")
		}
	}
	if view := b.Ask(t.Context(), "a", "op", "owner", 0); view.GetViewJson() != `{"text":"being written"}` {
		t.Fatalf("the answer of the other worker is not shown: %v", view)
	}
	// Nobody answers for a worker that is gone. What is saved is shown soon.
	began := time.Now()
	if view := b.Ask(t.Context(), "gone", "op", "owner", 0); view != nil || time.Since(began) > 2*peerTime {
		t.Fatalf("a worker that is gone: %v after %v", view, time.Since(began))
	}
}

func TestSnapshots(t *testing.T) {
	w := newWorld(t)
	s := w.side("a")
	first := js.Obj("changes", []any{}, "n", 1.0)
	got, err := s.Snapshots.Commit(t.Context(), "u", "m1", first)
	w.ok(err)
	w.equal(string(js.Stringify(got)), string(js.Stringify(first)))
	got, err = s.Snapshots.Commit(t.Context(), "u", "m1", js.Obj("n", 2.0))
	w.ok(err)
	w.equal(string(js.Stringify(got)), string(js.Stringify(first)))
	large := js.Obj("text", strings.Repeat("x", 5<<20))
	for _, id := range []string{"m2", "m3", "m4"} {
		_, err = s.Snapshots.Commit(t.Context(), "u", id, large)
		w.ok(err)
	}
	all, err := s.Snapshots.Load(t.Context(), "u", []string{"m1", "gone", "m2", "m3", "m4"})
	w.ok(err)
	w.equal(len(all), 4)
	if other, err := s.Snapshots.Load(t.Context(), "somebody else", []string{"m1"}); err != nil || len(other) != 0 {
		t.Fatal(other, err)
	}
	ids, seen, rounds := []string{"m1", "gone", "m2", "m3", "m4"}, []string{}, 0
	for len(ids) > 0 {
		out, err := s.client.GetView(t.Context(), &agentruntimev1.GetViewRequest{SnapshotIds: ids, SnapshotUserId: "u"})
		w.ok(err)
		for _, one := range out.GetSnapshots() {
			seen = append(seen, fmt.Sprint(one.GetAssistantMessageId(), one.GetSnapshotJson() != ""))
		}
		ids = out.GetRemainingSnapshotIds()
		rounds++
	}
	w.equal(seen, "[m1true gonefalse m2true m3true m4true]")
	w.equal(rounds, 2)
	// Of a snapshot, only the list of its sources ever gets shorter.
	short := js.Obj("changes", []any{}, "injectedSourcesOnly", true)
	w.ok(s.Snapshots.Replace(t.Context(), "u", "m1", short))
	w.ok(s.Snapshots.Replace(t.Context(), "u", "gone", short))
	all, err = s.Snapshots.Load(t.Context(), "u", []string{"m1", "gone"})
	w.ok(err)
	w.equal(string(js.Stringify(all["m1"])), string(js.Stringify(short)))
	w.equal(len(all), 1)
	if ttl := w.db.TTL(t.Context(), s.Snapshots.key("u", "m1")).Val(); ttl < 59*time.Minute || ttl > time.Hour {
		t.Fatal(ttl)
	}
}

// trips counts how often Redis is waited for to read snapshots, and how much the
// largest answer had.
type trips struct{ n, most atomic.Int64 }

func (*trips) DialHook(next redis.DialHook) redis.DialHook { return next }

func (c *trips) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error {
		err := next(ctx, cmd)
		c.count(cmd)
		return err
	}
}

func (c *trips) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return func(ctx context.Context, cmds []redis.Cmder) error {
		err := next(ctx, cmds)
		c.count(cmds...)
		return err
	}
}

func (c *trips) count(cmds ...redis.Cmder) {
	size, reads := 0, false
	for _, cmd := range cmds {
		if !strings.Contains(fmt.Sprint(cmd.Args()...), "GETEX") && cmd.Name() != "getex" {
			continue
		}
		reads = true
		switch cmd := cmd.(type) {
		case *redis.StringCmd:
			size += len(cmd.Val())
		case *redis.Cmd:
			text, _ := cmd.Val().(string)
			size += len(text)
		}
	}
	if reads {
		c.n.Add(1)
		c.most.Store(max(c.most.Load(), int64(size)))
	}
}

// Most answers of a long topic have no snapshot, and each still has to be
// looked for.
func TestSnapshotsAreReadTogether(t *testing.T) {
	w := newWorld(t)
	s := w.side("a")
	ids := make([]string, mostSnapshots)
	for i := range ids {
		ids[i] = fmt.Sprint("m", i)
	}
	_, err := s.Snapshots.Commit(t.Context(), "u", "m40", js.Obj("n", 1.0))
	w.ok(err)
	waited := &trips{}
	w.db.AddHook(waited)
	found, looked, err := s.Snapshots.Read(t.Context(), "u", ids, snapshotBytes)
	w.ok(err)
	w.equal(looked, len(ids))
	w.equal(len(found), 1)
	w.equal(found["m40"], `{"n":1}`)
	w.equal(waited.n.Load(), int64(mostSnapshots/snapshotBatch))
}

// A batch has a limit even when every snapshot in it is large.
func TestLargeSnapshotsAreReadAlone(t *testing.T) {
	w := newWorld(t)
	s := w.side("a")
	ids := []string{}
	for i := range 6 {
		ids = append(ids, fmt.Sprint("m", i))
		_, err := s.Snapshots.Commit(t.Context(), "u", ids[i], js.Obj("text", strings.Repeat("x", 3<<20)))
		w.ok(err)
	}
	waited := &trips{}
	w.db.AddHook(waited)
	found, looked, err := s.Snapshots.Read(t.Context(), "u", ids, snapshotBytes)
	w.ok(err)
	w.equal(looked, 3)
	w.equal(len(found), 3)
	w.equal(len(found["m2"]) > 3<<20, true)
	w.equal(waited.n.Load(), int64(4))
	if most := waited.most.Load(); most > 4<<20 {
		t.Fatal(most)
	}
}

func TestEstimateChangesNothing(t *testing.T) {
	w := newWorld(t)
	s := w.side("a")
	ask := func(text string, window int) *agentruntimev1.ContextEstimate {
		out, err := s.client.EstimateContext(t.Context(), &agentruntimev1.EstimateContextRequest{
			Scope: &agentruntimev1.TurnScope{UserId: "u", TopicId: "tpc", AgentId: "agt", HistoryRev: 7, Generation: 2}, PendingActions: 1,
			Context: &agentruntimev1.TurnContext{MaterialsJson: `{"input":{"systemRole":"Be brief.","messages":[
				{"id":"q","role":"user","content":"` + text + `","createdAt":1,"updatedAt":1},{"id":"a","role":"assistant","content":"yes","parentId":"q","createdAt":2,"updatedAt":2},
				{"id":"q2","role":"user","content":"and?","parentId":"a","createdAt":3,"updatedAt":3}]},"model":{"agent":{"chatConfig":{}}}}`},
			Toolset: &agentruntimev1.Toolset{},
			Route:   &agentruntimev1.ModelRoute{Provider: "p", Model: "m", CardJson: fmt.Sprintf(`{"id":"m","contextWindowTokens":%d}`, window)},
		})
		w.ok(err)
		return out.GetEstimate()
	}
	small, large := ask("hi", 100_000), ask(strings.Repeat("many words ", 4000), 10_000)
	if small.GetInput() == 0 || small.GetInput() > 200 || small.GetCompression() != "none" || small.GetBudget() != 100_000 || small.GetPendingActions() != 1 || small.GetHistoryRev() != 7 {
		t.Fatal(small)
	}
	if large.GetInput() < 6000 || large.GetCompression() != "may_compress" {
		t.Fatal(large)
	}
	sum := uint64(0)
	for _, section := range large.GetSections() {
		sum += section.GetTokens()
	}
	if diff := int64(sum) - int64(large.GetInput()); diff < 0 || diff > 8 {
		t.Fatal(sum, large.GetInput())
	}
	if keys := testredis.Names(t, w.db, w.dep); len(keys) != 0 {
		t.Fatal(keys)
	}
}
