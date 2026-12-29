package tracing

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/klauspost/compress/zstd"
	"github.com/redis/go-redis/v9"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/tracing/s3test"
	"github.com/lobehub/lobehub/go/internal/redisdb"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/pkg/js"
)

type fixture struct {
	t      *testing.T
	ctx    context.Context
	db     *redis.Client
	dep    string
	s3, r2 *s3test.Server
	log    *lines
	// row is what the database says about a turn.
	row func(turn string) (path string, err error)
}

// lines collects the log.
type lines struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (l *lines) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.Write(p)
}

func (l *lines) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.String()
}

func setup(t *testing.T) *fixture {
	t.Helper()
	dep := "trace-" + strings.ToLower(rand.Text())
	db, err := redisdb.Open(testredis.URL(t), dep, 8)
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{t: t, ctx: context.Background(), db: db, dep: dep, s3: s3test.New(t, "recordings"), r2: s3test.New(t, "files"), log: &lines{}, row: func(turn string) (string, error) { return pathOf(turn), nil }}
	f.r2.R2 = true
	t.Cleanup(func() { _ = db.Close() })
	testredis.Clean(t, db, dep)
	return f
}

func (f *fixture) ok(err error) {
	f.t.Helper()
	if err != nil {
		f.t.Fatal(err)
	}
}

func bucket(s *s3test.Server) Bucket {
	return Bucket{Endpoint: s.URL, Region: "auto", Name: s.Bucket, AccessKeyID: "id", SecretAccessKey: "secret", PathStyle: true}
}

func (f *fixture) service() *Service {
	f.t.Helper()
	s, err := New(Config{Redis: f.db, Deployment: f.dep, Recordings: bucket(f.s3), Snapshots: bucket(f.r2), Finished: f.finished, Log: slog.New(slog.NewTextHandler(f.log, nil))})
	f.ok(err)
	return s
}

func (f *fixture) finished(_ context.Context, turn string) (string, error) { return f.row(turn) }

func rootOf(turn string) string {
	return "agent-traces/v1/" + fingerprint([]byte("tenant")) + "/" + fingerprint([]byte(turn)) + "/"
}

func pathOf(turn string) string { return "agent-traces/agt/tpc/" + turn + ".json.zst" }

func startOf(turn string) *agentruntimev1.StartRequest {
	return &agentruntimev1.StartRequest{
		TurnId: turn, Scope: &agentruntimev1.TurnScope{UserId: "user", AgentId: "agt", TopicId: "tpc"}, Route: &agentruntimev1.ModelRoute{Provider: "openai", Model: "gpt"},
		Trace: &agentruntimev1.TracePolicy{Record: true, Prefix: rootOf(turn)},
	}
}

// played is a turn that a test carries out without an engine.
type played struct {
	f      *fixture
	id     string
	ledger *state.Ledger
	claim  *state.Claim
	record engine.Record
	at     int64
	step   int
	said   []any
}

func (f *fixture) play(s *Service, id string) *played {
	f.t.Helper()
	p := &played{f: f, id: id, at: time.Now().Add(-time.Minute).UnixMilli(), said: []any{js.Obj("role", "system", "content", "<Be> kind & brief")}}
	p.ledger = state.New(f.db, state.Config{Deployment: f.dep, Worker: "worker"})
	_, err := p.ledger.Start(f.ctx, state.Request{Turn: id, Owner: "topic-" + id, Group: "group", Start: []byte("start")})
	f.ok(err)
	p.take(s, startOf(id))
	return p
}

// take claims the turn, as a worker does that begins or takes over.
func (p *played) take(s *Service, start *agentruntimev1.StartRequest) {
	p.f.t.Helper()
	claim, _, err := p.ledger.Next(p.f.ctx, state.Room{})
	p.f.ok(err)
	if claim == nil || claim.Turn != p.id {
		p.f.t.Fatalf("claimed %v", claim)
	}
	p.claim, p.record = claim, s.Open(start)
}

func (p *played) save(last ...engine.Part) {
	p.f.t.Helper()
	p.f.ok(p.claim.Save(p.f.ctx, state.Change{Trace: p.record.Pending(last...)}))
	p.record.Saved(!p.claim.Untraced)
}

func (p *played) fields(kind string, more ...any) *js.Object {
	p.at += 1000
	return js.Obj("stepIndex", float64(p.step), "stepType", kind, "startedAt", float64(p.at-1000), "completedAt", float64(p.at), "executionTimeMs", 1000.0,
		"totalCost", 0.5, "totalTokens", 10.0, "turn", js.Obj("schema", turnSchema, "iterationNo", float64(p.step/2+1), "epoch", float64(p.claim.Epoch))).Assign(js.Obj(more...))
}

// ask is a step in which the model answers.
func (p *played) ask(text string) {
	p.f.t.Helper()
	p.said = append(p.said, js.Obj("role", "user", "content", text))
	id := fmt.Sprintf("call-%d", p.step)
	tools := []any{js.Obj("type", "function", "function", js.Obj("name", "find", "parameters", js.Obj("properties", js.Obj("api_key", js.Obj("type", "string")))))}
	p.record.Add(engine.Part{Step: p.step, Assembly: &engine.Assembly{
		Input: js.Obj("messages", p.said, "model", "gpt", "systemRole", "Be kind", "toolsConfig", js.Obj("tools", []any{"find"})), Messages: append([]any{}, p.said...),
		Metadata: js.Obj("trimmed", 0.0), Payload: js.Obj("model", "gpt", "temperature", 0.5, "tools", tools),
	}})
	p.record.Sent(p.step, id, js.Stringify(js.Obj("model", "gpt", "messages", append([]any{}, p.said...), "stream", true, "tools", tools)))
	p.record.Add(engine.Part{Step: p.step, Fields: js.Obj("events", []any{js.Obj("type", "llm_result", "result", js.Obj("content", "answer "+text))},
		"turn", js.Obj("llmCalls", []any{js.Obj("llmCallId", id, "epoch", float64(p.claim.Epoch), "iterationNo", 1.0, "model", "gpt", "provider", "openai",
			"status", "completed", "reservedAtMs", float64(p.at), "usage", js.Obj("totalTokens", 10.0))}))})
	fields := p.fields(llmStep, "content", "answer "+text)
	js.AsObject(fields.Get("turn")).Set("llmCallId", id)
	p.record.Add(engine.Part{Step: p.step, Last: true, Fields: fields})
	p.step++
	p.said = append(p.said, js.Obj("role", "assistant", "content", "answer "+text))
	p.save()
}

const llmStep = "call_llm"

// use is a step in which a tool runs.
func (p *played) use(output string) {
	p.f.t.Helper()
	p.record.Add(engine.Part{Step: p.step, Fields: js.Obj("events", []any{js.Obj("type", "tool_result", "id", "c", "result", output)}, "toolsResult", []any{js.Obj("output", output)})})
	p.record.Add(engine.Part{Step: p.step, Last: true, Fields: p.fields("call_tool")})
	p.step++
	p.said = append(p.said, js.Obj("role", "tool", "content", output))
	p.save()
}

func (p *played) parts() []engine.Part {
	done := engine.Part{Step: p.step, Last: true, Fields: p.fields(llmStep, "events", []any{js.Obj("type", "done", "reason", "completed")})}
	return []engine.Part{done, {Step: p.step + 1, End: js.Obj("completedAt", float64(p.at), "completionReason", "done", "status", "done", "steps", float64(p.step+1),
		"totalCost", 0.5*float64(p.step), "totalTokens", 10.0*float64(p.step))}}
}

func (p *played) seal() {
	p.f.t.Helper()
	p.f.ok(p.claim.Seal(p.f.ctx, state.Change{Trace: p.record.Pending(p.parts()...)}))
	p.record.Saved(!p.claim.Untraced)
	p.step++
}

func (p *played) finish() {
	p.f.t.Helper()
	p.seal()
	p.f.ok(p.claim.Finish(p.f.ctx, nil))
}

func (f *fixture) keys(turn string) []string { return state.TraceKeys(f.dep, turn) }

func (f *fixture) field(turn, name string) string {
	return f.db.HGet(f.ctx, f.keys(turn)[0], name).Val()
}

// now makes the work of a turn due.
func (f *fixture) now(turn string, lists ...string) {
	f.t.Helper()
	for _, list := range lists {
		if f.at(turn, list) != 0 {
			testredis.Due(f.t, f.db, f.list(list), list, f.keys(turn)[0], turn, 1)
		}
	}
}

func (f *fixture) list(name string) string { return state.Lists(f.db, f.dep).Key(name) }

// at is when a turn is due on a list as its record says, in ms, or 0.
func (f *fixture) at(turn, list string) float64 {
	at, _ := f.db.HGet(f.ctx, f.keys(turn)[0], "at:"+list).Float64()
	return at
}

// upload ships everything that is queued.
func (f *fixture) upload(s *Service, turn string) {
	f.t.Helper()
	for range 50 {
		f.now(turn, "upload")
		f.ok(s.ship(f.ctx, turn))
		if f.at(turn, "upload") == 0 {
			return
		}
	}
	f.t.Fatal("there is always more to upload")
}

func (f *fixture) store(s *Service, turn string) {
	f.t.Helper()
	f.upload(s, turn)
	f.now(turn, "final")
	f.ok(s.writeBack(f.ctx, turn))
}

func (f *fixture) latest(turn string) *latest {
	f.t.Helper()
	body := f.s3.Body(rootOf(turn) + latestName)
	if body == nil {
		return nil
	}
	out := &latest{}
	f.ok(json.Unmarshal(body, out))
	return out
}

type snapshot struct {
	Steps []struct {
		Index   int              `json:"stepIndex"`
		Kind    string           `json:"stepType"`
		Events  []map[string]any `json:"events"`
		Content string           `json:"content"`
		Results []any            `json:"toolsResult"`
		CE      *struct {
			Pool   map[string]any    `json:"pool"`
			Inputs map[string]string `json:"inputRefs"`
			Output string            `json:"outputRef"`
		} `json:"contextEngine"`
		Turn map[string]any `json:"turn"`
	} `json:"steps"`
	Agent     string         `json:"agentId"`
	Operation string         `json:"operationId"`
	Reason    string         `json:"completionReason"`
	Completed int64          `json:"completedAt"`
	Total     int            `json:"totalSteps"`
	Cost      float64        `json:"totalCost"`
	Turn      map[string]any `json:"turn"`
}

func unpack(t *testing.T, body []byte) *snapshot {
	t.Helper()
	reader, err := zstd.NewReader(bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	raw, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	out := &snapshot{}
	if err = json.Unmarshal(raw, out); err != nil {
		t.Fatal(err)
	}
	return out
}

func (f *fixture) snapshot(turn string) *snapshot {
	f.t.Helper()
	body := f.r2.Body(pathOf(turn))
	if body == nil {
		f.t.Fatalf("no snapshot, only %q\n%s", f.r2.Keys(""), f.log)
	}
	// The CLI of LobeHub can read what is kept here.
	if dir := os.Getenv("TRACE_TEST_KEEP"); dir != "" {
		f.ok(os.WriteFile(filepath.Join(dir, strings.ReplaceAll(f.t.Name(), "/", "_")+"."+turn+".json.zst"), body, 0o600))
	}
	return unpack(f.t, body)
}

// messages puts the messages together that a step sent, as readers do.
func (s *snapshot) messages(t *testing.T, step int) string {
	t.Helper()
	pool := map[string]any{}
	for _, one := range s.Steps {
		if one.CE != nil {
			for ref, value := range one.CE.Pool {
				pool[ref] = value
			}
		}
	}
	var refs []any
	for ref := s.Steps[step].CE.Output; ref != ""; {
		node, ok := pool[ref].(map[string]any)
		if !ok {
			t.Fatalf("step %d refers to a list that is not there", step)
		}
		refs = append(append([]any{}, node["refs"].([]any)...), refs...)
		ref, _ = node["base"].(string)
	}
	var out strings.Builder
	for _, ref := range refs {
		value, ok := pool[ref.(string)].(map[string]any)
		if !ok {
			t.Fatalf("step %d refers to a message that is not there", step)
		}
		fmt.Fprintf(&out, "%v:%v|", value["role"], value["content"])
	}
	return out.String()
}

func eventually(t *testing.T, what string, done func() bool) {
	t.Helper()
	for end := time.Now().Add(20 * time.Second); !done(); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("never happened: " + what)
		}
	}
}

func partOf(step int, output string) engine.Part {
	return engine.Part{Step: step, Fields: js.Obj("events", []any{js.Obj("type", "tool_result", "result", output)})}
}

// hold stops the n-th request of a kind until release is closed. Arrived is
// closed when it came.
func (f *fixture) hold(server *s3test.Server, op string, n int) (arrived, release chan struct{}) {
	arrived, release = make(chan struct{}), make(chan struct{})
	f.t.Cleanup(func() {
		// The server does not stop before its requests end.
		select {
		case <-release:
		default:
			close(release)
		}
	})
	var mu sync.Mutex
	server.Break(func(r s3test.Request) *s3test.Fault {
		mu.Lock()
		defer mu.Unlock()
		if r.Op != op {
			return nil
		}
		n--
		if n != -1 {
			return nil
		}
		close(arrived)
		return &s3test.Fault{Wait: release}
	})
	return arrived, release
}

// A worker that loses a turn stores nothing more of it. What it had set aside for
// that is free for other turns, also when a part is still being written.
func TestAnAbandonedRecordKeepsNoRoom(t *testing.T) {
	f := setup(t)
	s := f.service()
	noise := func() []byte {
		raw := make([]byte, 2*largeBody)
		_, _ = rand.Read(raw)
		return js.Stringify(js.Obj("model", "gpt", "input", hex.EncodeToString(raw)))
	}
	for n := range 40 {
		r := s.Open(startOf(fmt.Sprint("t", n))).(*record)
		r.Sent(0, "a", noise())
		if n%2 == 0 {
			r.settle()
			if s.bodies.bytes.Load() == 0 {
				t.Fatal("nothing was set aside")
			}
			r.Pending()
		}
		r.Close()
		r.Sent(1, "late", noise())
		r.settle()
		if left := s.bodies.bytes.Load(); left != 0 {
			t.Fatal(left, "bytes are set aside for nobody")
		}
	}
}

// settle waits until everything is written.
func (r *record) settle() {
	r.mu.Lock()
	defer r.mu.Unlock()
	for r.busy {
		r.idle.Wait()
	}
}
