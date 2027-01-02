package worker

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/jackc/pgx/v5/pgxpool"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1/agentruntimev1connect"
	"github.com/lobehub/lobehub/go/internal/agentgateway"
	"github.com/lobehub/lobehub/go/internal/redisdb"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
	"github.com/lobehub/lobehub/go/pkg/testdb"
)

const secret = "ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA="

func seal(t *testing.T, text string) []byte {
	raw, err := base64.StdEncoding.DecodeString(secret)
	ok(t, err)
	block, err := aes.NewCipher(raw)
	ok(t, err)
	key, err := cipher.NewGCM(block)
	ok(t, err)
	iv := make([]byte, 12)
	rand.Read(iv)
	out := key.Seal(nil, iv, []byte(text), nil)
	at := len(out) - 16
	return []byte(hex.EncodeToString(iv) + ":" + hex.EncodeToString(out[at:]) + ":" + hex.EncodeToString(out[:at]))
}

func ok(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// lobehub is everything around a worker: the server, a provider, the gateway
// and the stores.
type lobehub struct {
	agentruntimev1connect.UnimplementedHostServiceHandler
	t *testing.T
	// account may do less than the owner of the tables.
	sql, account *pgxpool.Pool
	config       Config
	gate         string
	provider     http.HandlerFunc
	model        string
	// last is what the next worker does before its end.
	last func()

	mu     sync.Mutex
	bodies []string
	agents []string
	events []*agentruntimev1.TurnEvent
	calls  []*agentruntimev1.ExecuteToolRequest
}

func (l *lobehub) ExecuteTool(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, out *connect.ServerStream[agentruntimev1.ExecuteToolEvent]) error {
	wanted := ""
	if l.config.Certificate == nil {
		wanted = "Bearer " + l.config.RPCToken
	}
	if call, _ := connect.CallInfoForHandlerContext(ctx); call.RequestHeader().Get("Authorization") != wanted {
		return connect.NewError(connect.CodeUnauthenticated, nil)
	}
	if r.GetApiName() == "check_context_sources" {
		return out.Send(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{StateJson: `{"revoked":[]}`, Success: true}}})
	}
	if r.GetApiName() == "sign_device_run" {
		return connect.NewError(connect.CodeInternal, nil)
	}
	l.mu.Lock()
	l.calls = append(l.calls, r)
	l.mu.Unlock()
	return out.Send(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{Content: "42", Success: true}}})
}

func (l *lobehub) OnTurnEvent(_ context.Context, r *agentruntimev1.TurnEvent) (*agentruntimev1.TurnEventAck, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	// The end only counts once the operation has ended, as in LobeHub.
	var status string
	err := l.sql.QueryRow(context.Background(), `SELECT status FROM agent_operations WHERE id = $1`, r.GetTurnId()).Scan(&status)
	if err == nil && r.GetFinished() != nil && (status == "running" || strings.HasPrefix(status, "waiting")) {
		return nil, connect.NewError(connect.CodeUnavailable, errors.New("the turn has not ended"))
	}
	l.events = append(l.events, r)
	if err != nil {
		return nil, connect.NewError(connect.CodeNotFound, err)
	}
	return &agentruntimev1.TurnEventAck{}, nil
}

// marked is a gateway that the Worker calls with the secret of its proxy.
func (l *lobehub) marked(gate http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("x-lobe-gateway-secret"); strings.HasPrefix(r.URL.Path, "/internal/") && got != l.config.RequestSecret {
			l.t.Errorf("%s without the secret: %q", r.URL.Path, got)
		}
		gate.ServeHTTP(w, r)
	})
}

func newLobehub(t *testing.T) *lobehub {
	t.Helper()
	t.Parallel()
	l := &lobehub{t: t}
	db := testdb.Open(t, "../store/grants.sql", "lobehub_agent_runtime")
	l.sql, l.account = db.Owner, db.Service(t)
	env := map[string]string{"KEY_VAULTS_SECRET": secret}
	l.config = Config{
		RedisURL: testredis.URL(t), Deployment: "node-" + strings.ToLower(rand.Text()), DatabaseURL: db.URL, ServiceToken: rand.Text() + rand.Text(), RPCToken: rand.Text() + rand.Text(),
		GatewayToken: rand.Text() + rand.Text(), RequestSecret: "edge-secret", Version: "2.1.0",
		Log: slog.New(slog.NewTextHandler(testLog{t}, &slog.HandlerOptions{Level: slog.LevelWarn})),
		Env: func(name string) (string, bool) { value, set := env[name]; return value, set },
	}
	t.Cleanup(func() {
		db, err := redisdb.Open(l.config.RedisURL, l.config.Deployment, 1)
		ok(t, err)
		defer db.Close()
		if keys, _ := db.Keys(context.Background(), l.pattern()).Result(); len(keys) > 0 {
			db.Del(context.Background(), keys...)
		}
	})

	gate, err := agentgateway.New(agentgateway.Config{ServiceToken: l.config.GatewayToken, Keys: testticket.Keys(), AllowedOrigins: []string{"https://lobehub.test"}})
	ok(t, err)
	server := httptest.NewServer(l.marked(gate))
	t.Cleanup(func() { _ = gate.Close(); server.Close() })
	l.gate, l.config.GatewayURL = server.URL, server.URL

	mux := http.NewServeMux()
	mux.Handle(agentruntimev1connect.NewHostServiceHandler(l))
	host := httptest.NewServer(mux)
	t.Cleanup(host.Close)
	// Only tools and events go to the port for internal calls.
	l.config.HostURL, l.config.RPCURL = "http://127.0.0.1:1", host.URL

	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		l.mu.Lock()
		l.bodies, l.agents = append(l.bodies, string(body)), append(l.agents, r.Header.Get("User-Agent")+" "+r.Header.Get("Authorization"))
		l.mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		l.provider(w, r)
	}))
	t.Cleanup(model.Close)
	l.model = model.URL

	l.exec(`INSERT INTO users (id) VALUES ('u')`)
	l.exec(`INSERT INTO agents (id, slug, user_id) VALUES ('agt', 'agt', 'u')`)
	l.exec(`INSERT INTO topics (id, user_id, agent_id, status, metadata) VALUES ('tpc', 'u', 'agt', 'running',
		'{"runningOperation":{"operationId":"op_1798459200000_agt_a_tpc_1_go_0123456789abcdef"},"turnBranch":{"id":"b","activeTurnId":"op_1798459200000_agt_a_tpc_1_go_0123456789abcdef","generation":1,"historyRev":4,"tailMessageId":"q"}}')`)
	l.exec(`INSERT INTO messages (id, role, content, user_id, topic_id) VALUES ('q', 'user', 'hi', 'u', 'tpc'), ('a1', 'assistant', '...', 'u', 'tpc')`)
	l.exec(fmt.Sprintf(`INSERT INTO agent_operations (id, user_id, agent_id, topic_id, status, started_at, metadata) VALUES ('op_1798459200000_agt_a_tpc_1_go_0123456789abcdef', 'u', 'agt', 'tpc', 'running', now(), '{"turn":{"generation":1,"deploymentId":%q}}')`, l.config.Deployment))
	// Count the statements that write each table. One statement that writes
	// two tables counts twice.
	l.exec(`CREATE TABLE writes (place text, kind text);
		CREATE FUNCTION count_write() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS
			$$ BEGIN EXECUTE format('INSERT INTO %I.writes VALUES ($1, $2)', TG_TABLE_SCHEMA) USING TG_TABLE_NAME, TG_OP; RETURN NULL; END $$;
		DO $$ DECLARE place text; BEGIN
			FOR place IN SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename <> 'writes' LOOP
				EXECUTE format('CREATE TRIGGER count_write AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH STATEMENT EXECUTE FUNCTION count_write()', place);
			END LOOP;
		END $$`)
	return l
}

// pattern matches every key of the deployment.
func (l *lobehub) pattern() string {
	return "agent:*:" + l.config.Deployment + ":*"
}

type testLog struct{ t *testing.T }

func (l testLog) Write(p []byte) (int, error) {
	l.t.Log(strings.TrimSpace(string(p)))
	return len(p), nil
}

func (l *lobehub) exec(sql string) {
	l.t.Helper()
	_, err := l.sql.Exec(context.Background(), sql)
	ok(l.t, err)
}

func (l *lobehub) read(sql string) (out string) {
	l.t.Helper()
	ok(l.t, l.sql.QueryRow(context.Background(), sql).Scan(&out))
	return out
}

// worker starts a process. Its done is closed once it left.
type worker struct {
	*Node
	url    string
	client agentruntimev1connect.TurnServiceClient
	kill   func()
	done   chan struct{}
}

func (l *lobehub) worker() *worker {
	l.t.Helper()
	n, err := New(l.config)
	ok(l.t, err)
	server := httptest.NewServer(n.Handler())
	ctx, cancel := context.WithCancel(context.Background())
	w := &worker{Node: n, url: server.URL, kill: cancel, done: make(chan struct{})}
	last := l.last
	if last == nil {
		last = func() {}
	}
	go func() { defer close(w.done); n.Run(ctx, last) }()
	l.t.Cleanup(func() { cancel(); <-w.done; server.Close(); ok(l.t, n.Close()) })
	w.client = agentruntimev1connect.NewTurnServiceClient(server.Client(), server.URL, connect.WithInterceptors(connect.UnaryInterceptorFunc(func(next connect.UnaryFunc) connect.UnaryFunc {
		return func(ctx context.Context, r connect.AnyRequest) (connect.AnyResponse, error) {
			r.Header().Set("Authorization", "Bearer "+l.config.ServiceToken)
			return next(ctx, r)
		}
	})))
	return w
}

func (l *lobehub) request() *agentruntimev1.StartRequest {
	manifest := `{"identifier":"math","meta":{"title":"Math"},"type":"builtin","api":[{"name":"add","description":"Adds","parameters":{"type":"object","properties":{}}}]}`
	return &agentruntimev1.StartRequest{
		TurnId: "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", UserMessageId: "q", AssistantMessageId: "a1",
		Scope: &agentruntimev1.TurnScope{UserId: "u", AgentId: "agt", TopicId: "tpc", BranchId: "b", HistoryRev: 4, Generation: 1, Trigger: "chat"},
		Context: &agentruntimev1.TurnContext{MaterialsJson: `{"input":{"systemRole":"Be brief.","messages":[{"id":"q","role":"user","content":"hi","createdAt":1767323045000,"updatedAt":1767323045000}]},
			"model":{"agent":{"chatConfig":{}},"facts":{"cards":[{"id":"m","providerId":"openai","abilities":{"functionCall":true}}]}}}`},
		Toolset: &agentruntimev1.Toolset{
			Tools:           []*agentruntimev1.Tool{{Identifier: "math", ManifestJson: manifest, Source: "builtin", Executor: "server"}},
			DefinitionsJson: `[{"function":{"description":"Adds","name":"math____add____builtin","parameters":{"type":"object","properties":{}}},"type":"function"}]`, EnabledIds: []string{"math"},
		},
		Approval: &agentruntimev1.Approval{Mode: "headless"},
		Route: &agentruntimev1.ModelRoute{
			Provider: "openai", Model: "m", ApiType: "openai", CardJson: `{"id":"m","providerId":"openai","contextWindowTokens":100000}`,
			OptionsJson: fmt.Sprintf(`{"baseURL":%q}`, l.model+"/v1"), Credential: &agentruntimev1.Credential{Sealed: seal(l.t, `{"apiKey":"sk-test"}`)},
		},
	}
}

// received is what reached the fake services so far. Their handlers may still run.
type received struct {
	bodies, agents []string
	calls          []*agentruntimev1.ExecuteToolRequest
}

func (l *lobehub) received() received {
	l.mu.Lock()
	defer l.mu.Unlock()
	return received{slices.Clone(l.bodies), slices.Clone(l.agents), slices.Clone(l.calls)}
}

func (l *lobehub) finished() *agentruntimev1.Finished {
	l.t.Helper()
	for end := time.Now().Add(15 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		l.mu.Lock()
		for _, e := range l.events {
			if e.GetFinished() != nil {
				l.mu.Unlock()
				return e.GetFinished()
			}
		}
		l.mu.Unlock()
	}
	l.t.Fatal("the turn did not end")
	return nil
}

// watch subscribes like a browser and returns the kinds of what arrives until
// the turn ends.
func (l *lobehub) watch() <-chan []string {
	l.t.Helper()
	conn, _, err := websocket.Dial(l.t.Context(), l.gate+"/v2/ws?clientId=c&token="+testticket.Browser(l.t, "u"), &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {"https://lobehub.test"}}})
	ok(l.t, err)
	conn.SetReadLimit(4 << 20)
	ok(l.t, wsjson.Write(l.t.Context(), conn, map[string]any{"type": "subscribe", "operationId": "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef"}))
	out := make(chan []string, 1)
	go func() {
		defer conn.CloseNow()
		var kinds []string
		defer func() { out <- kinds }()
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		for {
			var m map[string]any
			if wsjson.Read(ctx, conn, &m) != nil {
				return
			}
			event, _ := m["event"].(map[string]any)
			if kind, _ := event["type"].(string); kind != "" {
				kinds = append(kinds, kind)
				if kind == "agent_runtime_end" {
					return
				}
			}
		}
	}()
	return out
}

func send(w http.ResponseWriter, chunks ...string) {
	for _, chunk := range chunks {
		fmt.Fprintf(w, "data: {\"id\":\"c\",\"model\":\"m\",\"choices\":[{\"index\":0,%s}]}\n\n", chunk)
		w.(http.Flusher).Flush()
	}
}

func finish(w http.ResponseWriter) { fmt.Fprint(w, "data: [DONE]\n\n") }

// A turn passes through every real part: the RPC, the stores, the provider's
// protocol, a tool of the host, the gateway and a browser.
func TestATurnFromEndToEnd(t *testing.T) {
	l := newLobehub(t)
	l.provider = func(w http.ResponseWriter, r *http.Request) {
		l.mu.Lock()
		n := len(l.bodies)
		l.mu.Unlock()
		if n == 1 {
			send(w, `"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"math____add____builtin","arguments":"{}"}}]}`, `"delta":{},"finish_reason":"tool_calls"`)
		} else {
			send(w, `"delta":{"content":"It is "}`, `"delta":{"content":"42."}`, `"delta":{},"finish_reason":"stop"`)
		}
		finish(w)
	}
	w := l.worker()
	kinds := l.watch()
	_, err := w.client.Start(t.Context(), l.request())
	ok(t, err)
	if f := l.finished(); f.GetStatus() != "done" || f.GetReason() != "done" {
		t.Fatal(f)
	}
	if got := l.read(`SELECT content FROM messages WHERE topic_id = 'tpc' AND role = 'assistant' ORDER BY created_at DESC, id LIMIT 1`); got != "It is 42." {
		t.Fatal(got)
	}
	if got := l.read(`SELECT content FROM messages WHERE topic_id = 'tpc' AND role = 'tool'`); got != "42" {
		t.Fatal(got)
	}
	if got := l.read(`SELECT status || ' ' || llm_calls || ' ' || tool_calls FROM agent_operations`); got != "done 2 1" {
		t.Fatal(got)
	}
	// LobeHub writes four rows more when it takes the message in. A result is
	// stored as soon as it is there, and the next answer is opened after that.
	// What the search's triggers note of these writes is not the worker's.
	if got := l.read(`SELECT string_agg(place || ' ' || n, ', ' ORDER BY place) FROM (SELECT place, count(*) AS n FROM writes WHERE place <> 'fts_search_sync_outbox' GROUP BY place) w`); got != "agent_operations 5, message_plugins 2, messages 5, topics 2" {
		t.Error("writes: " + got)
	}
	var second struct{ Messages []struct{ Role string } }
	got := l.received()
	if len(got.bodies) != 2 {
		t.Fatalf("%q", got.bodies)
	}
	ok(t, json.Unmarshal([]byte(got.bodies[1]), &second))
	if second.Messages[len(second.Messages)-1].Role != "tool" || got.agents[0] != "lobehub/2.1.0 Bearer sk-test" {
		t.Fatalf("%q %q", got.bodies, got.agents)
	}
	seen := strings.Join(<-kinds, " ")
	for _, kind := range []string{"stream_start", "tool_start", "tool_end", "stream_chunk", "agent_runtime_end"} {
		if !strings.Contains(seen, kind) {
			t.Fatalf("no %s in %s", kind, seen)
		}
	}
}

// A worker's account has the rows of all tables, also of later ones, and nothing else.
func TestAccount(t *testing.T) {
	l := newLobehub(t)
	_, err := l.sql.Exec(t.Context(), `CREATE TABLE later (id serial PRIMARY KEY, name text)`)
	ok(t, err)
	for _, statement := range []string{
		`INSERT INTO later (name) VALUES ('x')`, `UPDATE later SET name = 'y' WHERE id = 1`, `SELECT name FROM later`, `DELETE FROM later`,
		`SELECT metadata FROM documents`, `SELECT id FROM user_memories`, `DELETE FROM agent_share_grants`, `SELECT last_value FROM fts_search_sync_revision_seq`,
	} {
		if _, err := l.account.Exec(t.Context(), statement); err != nil {
			t.Errorf("%s: %v", statement, err)
		}
	}
	for _, statement := range []string{
		`CREATE TABLE mine ()`, `ALTER TABLE later ADD COLUMN more text`, `DROP TABLE later`, `TRUNCATE later`, `CREATE INDEX ON later (name)`,
		`CREATE TRIGGER t BEFORE UPDATE ON later FOR EACH ROW EXECUTE FUNCTION suppress_redundant_updates_trigger()`, `CREATE TABLE child (id int REFERENCES later (id))`,
		`CREATE ROLE somebody`,
	} {
		if _, err := l.account.Exec(t.Context(), statement); err == nil || !strings.Contains(err.Error(), "42501") {
			t.Errorf("%s: %v", statement, err)
		}
	}
}

func (w *worker) get(t *testing.T, path, token string) (int, string) {
	t.Helper()
	request, err := http.NewRequestWithContext(t.Context(), http.MethodGet, w.url+path, nil)
	ok(t, err)
	request.Header.Set("Authorization", "Bearer "+token)
	reply, err := http.DefaultClient.Do(request)
	ok(t, err)
	defer reply.Body.Close()
	body, err := io.ReadAll(reply.Body)
	ok(t, err)
	return reply.StatusCode, string(body)
}

// A worker that is told to leave lets the reply in flight end, stays reachable
// for it, and the next worker does the rest.
func TestLeavingInTheMiddleOfAReply(t *testing.T) {
	l := newLobehub(t)
	begun, goOn := make(chan struct{}), make(chan struct{})
	l.provider = func(w http.ResponseWriter, r *http.Request) {
		l.mu.Lock()
		n := len(l.bodies)
		l.mu.Unlock()
		if n == 1 {
			send(w, `"delta":{"content":"Let me add."}`)
			close(begun)
			<-goOn
			send(w, `"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"math____add____builtin","arguments":"{}"}}]}`, `"delta":{},"finish_reason":"tool_calls"`)
		} else {
			send(w, `"delta":{"content":"42"}`, `"delta":{},"finish_reason":"stop"`)
		}
		finish(w)
	}
	first := l.worker()
	_, err := first.client.Start(t.Context(), l.request())
	ok(t, err)
	<-begun
	if status, _ := first.get(t, "/readyz", ""); status != http.StatusOK {
		t.Fatal(status)
	}
	for _, path := range []string{"/internal/v1/metrics", "/metrics"} {
		if status, _ := first.get(t, path, l.config.ServiceToken); status != http.StatusNotFound {
			t.Fatal(path, "shows the metrics on this port", status)
		}
	}
	first.Drain()
	out := httptest.NewRecorder()
	first.cfg.Metrics.Handler().ServeHTTP(out, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	text := out.Body.String()
	if !strings.Contains(text, `agent_runtime_worker_active_turns{engine="go-v1"} 1`) || !strings.Contains(text, `agent_runtime_worker_draining{engine="go-v1"} 1`) {
		t.Fatal(text)
	}
	for _, name := range []string{
		`agent_runtime_notifications_failed_total{engine="go-v1",kind="turn"} 0`, `agent_runtime_worker_redis_seconds_count{engine="go-v1",outcome="ok"}`, `agent_runtime_worker_database_seconds_count{engine="go-v1",outcome="ok"}`,
		`agent_runtime_worker_starts_total{engine="go-v1",outcome="accepted"} 1`, `agent_runtime_worker_turn_wait_seconds_count{engine="go-v1",reason="start"} 1`,
		`lobehub_agent_runs_executing{engine="go-v1"} 1`,
	} {
		if !strings.Contains(text, name) {
			t.Error(name, "is missing in", text)
		}
	}
	if strings.Contains(text, "op_go_1") {
		t.Error("the ID of a run became a label")
	}
	if status, _ := first.get(t, "/readyz", ""); status != http.StatusServiceUnavailable {
		t.Fatal(status)
	}
	second := l.worker()
	// The words are only in the first process.
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		view, err := second.client.GetView(t.Context(), &agentruntimev1.GetViewRequest{TurnId: "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", Visibility: "owner"})
		ok(t, err)
		if strings.Contains(view.String(), "Let me add.") {
			break
		}
		if time.Now().After(end) {
			t.Fatal(view)
		}
	}
	select {
	case <-first.done:
		t.Fatal("the worker left before the reply ended")
	default:
	}
	close(goOn)
	<-first.done
	if f := l.finished(); f.GetStatus() != "done" {
		t.Fatal(f)
	}
	if got := l.received(); len(got.bodies) != 2 || len(got.calls) != 1 {
		t.Fatalf("%d requests, calls %v", len(got.bodies), got.calls)
	}
}

// Calls for turns of other workers still come to one that has no turn left.
func TestAWorkerThatIsDoneStillAsksTheOthers(t *testing.T) {
	l := newLobehub(t)
	answering := make(chan struct{})
	goOn := sync.OnceFunc(func() { close(answering) })
	defer goOn()
	l.provider = func(w http.ResponseWriter, _ *http.Request) {
		send(w, `"delta":{"content":"Let me add."}`)
		<-answering
		send(w, `"delta":{},"finish_reason":"stop"`)
		finish(w)
	}
	idle, left := make(chan struct{}), make(chan struct{})
	leave := sync.OnceFunc(func() { close(left) })
	defer leave()
	l.last = func() { close(idle); <-left }
	first := l.worker()
	l.last = nil
	first.Drain()
	<-idle
	second := l.worker()
	_, err := first.client.Start(t.Context(), l.request())
	ok(t, err)
	for end := time.Now().Add(5 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		view, err := first.client.GetView(t.Context(), &agentruntimev1.GetViewRequest{TurnId: "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", Visibility: "owner"})
		ok(t, err)
		if strings.Contains(view.String(), "Let me add.") {
			break
		}
		if time.Now().After(end) {
			t.Fatal("the worker cannot say what the turn did", view)
		}
	}
	leave()
	<-first.done
	goOn()
	l.finished()
	second.Drain()
	<-second.done
}

func TestConfig(t *testing.T) {
	good := Config{
		HostURL: "http://host", RPCURL: "http://host:3313", GatewayURL: "https://gate",
		ServiceToken: strings.Repeat("a", 32), GatewayToken: strings.Repeat("b", 32), RPCToken: strings.Repeat("c", 32),
	}
	ok(t, good.check())
	for name, change := range map[string]func(*Config){
		"no host":       func(c *Config) { c.HostURL = "" },
		"no RPC port":   func(c *Config) { c.RPCURL = "" },
		"no RPC token":  func(c *Config) { c.RPCToken = "" },
		"one RPC token": func(c *Config) { c.RPCToken = c.ServiceToken },
		"a password":    func(c *Config) { c.GatewayURL = "https://u:p@gate" },
		"short token":   func(c *Config) { c.ServiceToken = "a" },
		"one token":     func(c *Config) { c.GatewayToken = c.ServiceToken },
		"a WebSocket":   func(c *Config) { c.GatewayURL = "wss://gate" },
		"release":       func(c *Config) { c.Release = "a|b" },
	} {
		c := good
		change(&c)
		if c.check() == nil {
			t.Errorf("%s was accepted", name)
		}
	}
	if _, err := OpenDatabase("postgres://u:hunter2@host:port/db", 1, nil); err == nil || strings.Contains(err.Error(), "hunter2") {
		t.Error(err)
	}
}

func TestGate(t *testing.T) {
	answer, status := "", http.StatusOK
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = io.WriteString(w, answer)
	}))
	defer server.Close()
	g := newGate(server.URL+"/", "t", "", nil)
	for _, c := range []struct {
		status int
		answer string
		want   connect.Code
	}{
		{200, `{"engine":"go-v1","mode":"standalone","agentAuthority":"go","agentRouteVersion":1,"deviceAuthority":"disabled","deviceRouteVersion":0}`, 0},
		{200, `{"engine":"go-v1","mode":"hybrid","agentAuthority":"edge","agentRouteVersion":3,"deviceAuthority":"edge","deviceRouteVersion":3}`, 0},
		{200, `{"engine":"go-v1","mode":"standalone","agentAuthority":"edge","agentRouteVersion":3,"deviceAuthority":"edge","deviceRouteVersion":3}`, connect.CodeFailedPrecondition},
		{200, `{"engine":"go-v1","mode":"standalone","agentAuthority":"go","agentRouteVersion":1,"deviceAuthority":"disabled"}`, connect.CodeFailedPrecondition},
		{200, `{"engine":"go-v1","mode":"standalone","agentAuthority":"go","agentRouteVersion":1,"deviceAuthority":"go","deviceRouteVersion":0}`, connect.CodeFailedPrecondition},
		{200, `{"engine":"other","mode":"standalone","agentAuthority":"go","agentRouteVersion":1,"deviceAuthority":"go","deviceRouteVersion":1}`, connect.CodeFailedPrecondition},
		{401, ``, connect.CodeFailedPrecondition},
		{503, ``, connect.CodeUnavailable},
		{429, ``, connect.CodeUnavailable},
	} {
		status, answer = c.status, c.answer
		route, err := g.route(t.Context())
		if c.want == 0 && (err != nil || route.GetEngine() != "go-v1") || c.want != 0 && connect.CodeOf(err) != c.want {
			t.Errorf("%d %s: %v %v", c.status, c.answer, route, err)
		}
		// A gateway that does not answer may still have the device.
		if got, want := g.noDevices(t.Context()), c.want == 0 && strings.Contains(c.answer, "disabled"); got != want {
			t.Errorf("%d %s: no devices: %t", c.status, c.answer, got)
		}
	}
	server.Close()
	if g.noDevices(t.Context()) {
		t.Error("a gateway that is away serves no devices")
	}
}
