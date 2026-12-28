package watchdog

import (
	"context"
	"crypto/rand"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
	"google.golang.org/protobuf/proto"

	"github.com/lobehub/lobehub/go/agent/durable"
	"github.com/lobehub/lobehub/go/agent/fleet"
	"github.com/lobehub/lobehub/go/agent/ledger"
	"github.com/lobehub/lobehub/go/agent/testredis"
	loopv1 "github.com/lobehub/lobehub/go/gen/lobehub/loop/v1"
	"github.com/lobehub/lobehub/go/loop/engine"
	"github.com/lobehub/lobehub/go/loop/store"
	"github.com/lobehub/lobehub/go/testdb"
)

type world struct {
	t   *testing.T
	ctx context.Context
	db  *redis.Client
	sql *pgxpool.Pool
	own testdb.DB
	dep string
}

func newWorld(t *testing.T) *world {
	t.Helper()
	t.Parallel()
	w := &world{t: t, ctx: context.Background(), dep: "watchdog-" + strings.ToLower(rand.Text())}
	var err error
	w.db, err = durable.Open(testredis.URL(t), w.dep, 8)
	w.ok(err)
	t.Cleanup(func() {
		for i := range durable.Partitions {
			if keys, _ := w.db.Keys(w.ctx, durable.Prefix(w.dep, i)+"*").Result(); len(keys) > 0 {
				w.db.Del(w.ctx, keys...)
			}
		}
		w.db.Close()
	})
	w.own = testdb.Open(t, "../store/grants.sql", "lobehub_agent_runtime")
	w.sql = w.own.Owner
	w.exec(`INSERT INTO users (id) VALUES ('u')`)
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
	_, err := w.sql.Exec(w.ctx, sql, args...)
	w.ok(err)
}

func (w *world) read(sql string) (out string) {
	w.t.Helper()
	w.ok(w.sql.QueryRow(w.ctx, sql).Scan(&out))
	return out
}

func (w *world) ledger(worker string) *ledger.Ledger {
	return ledger.New(w.db, ledger.Config{Deployment: w.dep, Worker: worker})
}

func (w *world) watchdog(checks ...Check) *Watchdog {
	w.t.Helper()
	l, db := w.ledger("watchdog-"+rand.Text()), store.New(w.own.Service(w.t))
	quiet := slog.New(slog.DiscardHandler)
	dog, err := New(Config{Ledger: l, Store: db, Engine: engine.New(l, engine.Config{Store: db, Log: quiet}), Checks: checks, Log: quiet, patience: time.Second})
	w.ok(err)
	return dog
}

// scan runs every check once and returns the names of the active alerts.
func scan(w *Watchdog) string {
	var names []string
	for _, c := range w.checks {
		w.run(context.Background(), c)
		for name := range c.active {
			names = append(names, name)
		}
	}
	return strings.Join(names, " ")
}

// turn records a turn in the database, and its execution state when wanted.
func (w *world) turn(id, status, loop string, started bool) {
	w.t.Helper()
	w.exec(`INSERT INTO topics (id, user_id, status, metadata) VALUES ($1, 'u', 'running', jsonb_build_object('runningOperation', jsonb_build_object('operationId', $2::text)))`, "tpc_"+id, id)
	w.exec(`INSERT INTO agent_operations (id, user_id, topic_id, status, started_at, created_at, step_count, llm_calls, total_cost, usage, metadata)
		VALUES ($1, 'u', $2, $3, now(), now() - interval '10 minutes', 4, 2, 0.5, '{"llm":{"apiCalls":2}}', jsonb_build_object('loop', jsonb_build_object('deploymentId', $5::text) || $4::jsonb))`, id, "tpc_"+id, status, loop, w.dep)
	if started {
		w.start(id)
	}
}

func (w *world) start(id string) {
	w.t.Helper()
	body, err := proto.Marshal(&loopv1.StartRequest{TurnId: id, Scope: &loopv1.TurnScope{UserId: "u", TopicId: "tpc_" + id}})
	w.ok(err)
	_, err = w.ledger("host").Start(w.ctx, id, "topic", "u", "", body)
	w.ok(err)
}

func (w *world) claim(id string) *ledger.Claim {
	w.t.Helper()
	c, err := w.ledger("worker").Take(w.ctx, id)
	w.ok(err)
	if c == nil {
		w.t.Fatal("not due: " + id)
	}
	return c
}

func (w *world) key(id, name string) string {
	keys, err := w.db.Keys(w.ctx, durable.Prefix(w.dep, durable.Partition(id))+"run:*"+name).Result()
	w.ok(err)
	if len(keys) != 1 {
		w.t.Fatalf("%d keys for %s", len(keys), name)
	}
	return keys[0]
}

// die ends the lease as if its worker had been killed long ago.
func (w *world) die(id string) {
	w.t.Helper()
	w.ok(w.db.HSet(w.ctx, w.key(id, "head"), "leaseUntil", 1).Err())
	w.ok(w.db.ZAdd(w.ctx, w.key(id, "due"), redis.Z{Score: 1, Member: id}).Err())
}

func (w *world) finished(id string) *loopv1.Finished {
	w.t.Helper()
	return w.end(id).GetFinished()
}

// end is the event that tells the host of the end of a turn.
func (w *world) end(id string) *loopv1.TurnEvent {
	w.t.Helper()
	for {
		event, err := w.ledger("worker").NextEvent(w.ctx, time.Minute)
		w.ok(err)
		if event == nil {
			return nil
		}
		message := &loopv1.TurnEvent{}
		w.ok(proto.Unmarshal(event.Body, message))
		w.ok(event.Confirm(w.ctx))
		if message.GetTurnId() == id && message.GetFinished() != nil {
			return message
		}
	}
}

// Two watchdogs find a turn that fell out of the queue; it returns once, and
// not before a live lease ends.
func TestLostEntriesReturnToTheQueue(t *testing.T) {
	w := newWorld(t)
	for _, id := range []string{"op_1798459200000_agt_a_tpc_queued_go_0123456789abcdef", "op_1798459200000_agt_a_tpc_held_go_0123456789abcdef"} {
		w.start(id)
	}
	held := w.claim("op_1798459200000_agt_a_tpc_held_go_0123456789abcdef")
	for _, id := range []string{"op_1798459200000_agt_a_tpc_queued_go_0123456789abcdef", "op_1798459200000_agt_a_tpc_held_go_0123456789abcdef"} {
		w.ok(w.db.ZRem(w.ctx, durable.Prefix(w.dep, durable.Partition(id))+"run:due", id).Err())
	}
	a, b := w.watchdog(), w.watchdog()
	scan(a)
	scan(b)
	if a.counters["requeued_turns_total"] != 2 || b.counters["requeued_turns_total"] != 0 {
		t.Fatal(a.counters, b.counters)
	}
	score, err := w.db.ZScore(w.ctx, w.key("op_1798459200000_agt_a_tpc_held_go_0123456789abcdef", "due"), "op_1798459200000_agt_a_tpc_held_go_0123456789abcdef").Result()
	w.ok(err)
	if left := time.Until(time.UnixMilli(int64(score))); left < ledger.Lease-5*time.Second || left > ledger.Lease {
		t.Fatal("the lease was not respected", left)
	}
	w.ok(held.Release(w.ctx, 0, false))
	w.claim("op_1798459200000_agt_a_tpc_queued_go_0123456789abcdef")
	w.claim("op_1798459200000_agt_a_tpc_held_go_0123456789abcdef")
}

func TestATurnThatKeepsLosingItsWorkerEnds(t *testing.T) {
	w := newWorld(t)
	dog := w.watchdog()
	w.turn("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", "running", `{"generation":1}`, true)
	for range 2 {
		w.claim("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
		w.die("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
		if alerts := scan(dog); strings.Contains(alerts, "crash-loop") {
			t.Fatal(alerts)
		}
	}
	w.claim("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	// The third worker still lives.
	if alerts := scan(dog); strings.Contains(alerts, "crash-loop") || w.read(`SELECT status FROM agent_operations`) != "running" {
		t.Fatal(alerts)
	}
	w.die("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	if alerts := scan(dog); !strings.Contains(alerts, "crash-loop:op_1798459200000_agt_a_tpc_1_go_0123456789abcdef") {
		t.Fatal(alerts)
	}
	if got := w.read(`SELECT status || ' ' || completion_reason || ' ' || (error ->> 'type') FROM agent_operations`); got != "abandoned lease_expired OperationInactivityTimeout" {
		t.Fatal(got)
	}
	if f := w.finished("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef"); f.GetStatus() != "abandoned" || f.GetReason() != "lease_expired" {
		t.Fatal(f)
	}
	if dog.counters["abandoned_turns_total"] != 1 {
		t.Fatal(dog.counters)
	}
	if alerts := scan(dog); strings.Contains(alerts, "crash-loop") {
		t.Fatal("the alert is not over", alerts)
	}
}

// The database says that a turn runs or waits, and Redis has nothing about it.
func TestATurnWithoutStateEnds(t *testing.T) {
	for _, status := range []string{"running", "waiting_for_human"} {
		t.Run(status, func(t *testing.T) {
			w := newWorld(t)
			dog := w.watchdog()
			w.turn("op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef", status, `{"generation":1,"epoch":3}`, false)
			w.turn("op_1798459200000_agt_a_tpc_new_go_0123456789abcdef", "running", `{"generation":1}`, false)
			w.turn("op_1798459200000_agt_a_tpc_runs_go_0123456789abcdef", "running", `{"generation":1}`, true)
			w.turn("op_1798459200000_agt_a_tpc_done_go_0123456789abcdef", "done", `{"generation":1,"epoch":2}`, false)
			w.turn("op_other", "running", `{"epoch":2}`, false)
			w.exec(`UPDATE topics SET metadata = metadata || '{"loopBranch":{"id":"b","activeTurnId":"op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef","generation":1,"historyRev":4,"tailMessageId":"a1"}}' WHERE id = 'tpc_op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef'`)
			w.exec(`INSERT INTO messages (id, role, content, user_id, topic_id, metadata, created_at) VALUES
				('a1', 'assistant', 'one', 'u', 'tpc_op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef', '{"operationId":"op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef"}', now() - interval '3 minutes'),
				('a2', 'assistant', 'two', 'u', 'tpc_op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef', '{"operationId":"op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef"}', now() - interval '2 minutes'),
				('other', 'assistant', 'x', 'u', 'tpc_op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef', '{"operationId":"op_before"}', now()),
				('card', 'tool', '', 'u', 'tpc_op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef', '{}', now()),
				('ran', 'tool', '', 'u', 'tpc_op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef', '{"operationId":"op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef","toolExecutionTimeMs":5}', now()),
				('open', 'tool', '...', 'u', 'tpc_op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef', '{"operationId":"op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef"}', now()),
				('before', 'tool', '', 'u', 'tpc_op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef', '{"operationId":"op_before"}', now())`)
			w.exec(`INSERT INTO message_plugins (id, user_id, tool_call_id, intervention) VALUES
				('card', 'u', 'c1', '{"status":"pending","operationId":"op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef","batchId":"b"}'), ('ran', 'u', 'c2', NULL), ('open', 'u', 'c3', NULL), ('before', 'u', 'c4', NULL)`)
			alerts := scan(dog)
			if !strings.Contains(alerts, "lost:op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef") || !strings.Contains(alerts, "unstarted") || strings.Count(alerts, "lost:") != 1 {
				t.Fatal(alerts)
			}
			if dog.gauges["unstarted_turns_running"] != 1 || dog.counters["lost_turns_total"] != 1 {
				t.Fatal(dog.gauges, dog.counters)
			}
			if got := w.read(`SELECT string_agg(id || ' ' || status, ', ' ORDER BY id) FROM agent_operations`); got != "op_1798459200000_agt_a_tpc_done_go_0123456789abcdef done, op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef abandoned, op_1798459200000_agt_a_tpc_new_go_0123456789abcdef running, op_1798459200000_agt_a_tpc_runs_go_0123456789abcdef running, op_other running" {
				t.Fatal(got)
			}
			// What it did before is still known.
			if got := w.read(`SELECT step_count || ' ' || llm_calls || ' ' || total_cost::float8 || ' ' || usage::text || ' ' || (metadata #>> '{loop,epoch}') FROM agent_operations WHERE id = 'op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef'`); got != `4 2 0.5 {"llm": {"apiCalls": 2}} 4` {
				t.Fatal(got)
			}
			if got := w.read(`SELECT string_agg(m.id || ' ' || (p.intervention ->> 'status') || ' ' || m.content, ', ' ORDER BY m.id) FROM messages m JOIN message_plugins p ON p.id = m.id WHERE p.intervention IS NOT NULL`); got != "card aborted Tool execution was aborted by user., open aborted Tool execution was aborted by user." {
				t.Fatal(got)
			}
			if got := w.read(`SELECT string_agg(id || content || coalesce(error ->> 'type', ''), ', ' ORDER BY id) FROM messages WHERE role = 'assistant'`); got != "a1one, a2twoOperationInactivityTimeout, otherx" {
				t.Fatal(got)
			}
			if got := w.read(`SELECT coalesce(metadata ->> 'runningOperation', 'free') || ' ' || status FROM topics WHERE id = 'tpc_op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef'`); got != "free active" {
				t.Fatal(got)
			}
			if got := w.read(`SELECT metadata #>> '{loopBranch,tailMessageId}' FROM topics WHERE id = 'tpc_op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef'`); got != "a2" {
				t.Fatal(got)
			}
			f := w.finished("op_1798459200000_agt_a_tpc_lost_go_0123456789abcdef")
			if f.GetStatus() != "abandoned" || f.GetFinalMessageId() != "a2" {
				t.Fatal(f)
			}
			if alerts = scan(dog); strings.Contains(alerts, "lost:") {
				t.Fatal("it ended twice", alerts)
			}
		})
	}
}

// Its state is in another Redis, or under other keys of this one.
func TestATurnOfAnotherDeploymentIsNotLost(t *testing.T) {
	w := newWorld(t)
	w.turn("op_1798459200000_agt_a_tpc_other_go_0123456789abcdef", "running", `{"epoch":3,"deploymentId":"other"}`, false)
	w.turn("op_1798459200000_agt_a_tpc_asks_go_0123456789abcdef", "waiting_for_human", `{"epoch":3,"deploymentId":"other"}`, false)
	w.turn("op_1798459200000_agt_a_tpc_new_go_0123456789abcdef", "running", `{"deploymentId":"other"}`, false)
	w.turn("op_1798459200000_agt_a_tpc_nobody_go_0123456789abcdef", "running", `{"epoch":3,"deploymentId":null}`, false)
	if alerts := scan(w.watchdog()); alerts != "" {
		t.Fatal(alerts)
	}
	if got := w.read(`SELECT string_agg(status || (metadata #>> '{loop,epoch}'), ' ' ORDER BY id) FROM agent_operations WHERE id <> 'op_1798459200000_agt_a_tpc_new_go_0123456789abcdef'`); got != "waiting_for_human3 running3 running3" {
		t.Fatal(got)
	}
}

// The host tells the parent of a child, and looks at the share of a visitor.
func TestALostTurnStillKnowsWhoWaitsForIt(t *testing.T) {
	w := newWorld(t)
	w.turn("op_1798459200000_agt_a_tpc_child_go_0123456789abcdef", "running", `{"epoch":3,"parentDispatchId":"call","agentShare":{"shareId":"share","canUseDevice":true}}`, false)
	w.exec(`UPDATE topics SET sender_id = 'visitor' WHERE id = 'tpc_op_1798459200000_agt_a_tpc_child_go_0123456789abcdef'`)
	scan(w.watchdog())
	scope := w.end("op_1798459200000_agt_a_tpc_child_go_0123456789abcdef").GetScope()
	if scope.GetParentDispatchId() != "call" || scope.GetVisitor().GetUserId() != "visitor" || scope.GetVisitor().GetShareId() != "share" {
		t.Fatal(scope)
	}
}

// The watchdog may stop at any point between finding a lost turn and ending it.
func TestALostTurnEndsWithoutTheWatchdogThatFoundIt(t *testing.T) {
	w := newWorld(t)
	w.turn("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", "running", `{"epoch":7}`, false)
	dog := w.watchdog()
	lost, err := dog.Engine.Lost(w.ctx, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	w.ok(err)
	if !lost {
		t.Fatal("not found")
	}
	if lost, err = dog.Engine.Lost(w.ctx, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef"); lost || err != nil {
		t.Fatal("restored twice", err)
	}
	scan(w.watchdog())
	if got := w.read(`SELECT status || (metadata #>> '{loop,epoch}') FROM agent_operations`); got != "abandoned8" {
		t.Fatal(got)
	}
	if w.finished("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef") == nil {
		t.Fatal("the host does not learn about it")
	}
	// Now Redis has nothing about it anymore.
	if lost, err = dog.Engine.Lost(w.ctx, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef"); lost || err != nil {
		t.Fatal("an ended turn was restored", err)
	}
	w.turn("op_1798459200000_agt_a_tpc_2_go_0123456789abcdef", "running", `{"generation":1}`, false)
	if lost, err = dog.Engine.Lost(w.ctx, "op_1798459200000_agt_a_tpc_2_go_0123456789abcdef"); lost || err != nil {
		t.Fatal("a turn that never started was ended", err)
	}
	// A turn that is fine goes on at once.
	w.start("op_1798459200000_agt_a_tpc_2_go_0123456789abcdef")
	if ended, err := dog.Engine.Abandon(w.ctx, "op_1798459200000_agt_a_tpc_2_go_0123456789abcdef"); ended || err != nil {
		t.Fatal("a healthy turn was ended", err)
	}
	w.claim("op_1798459200000_agt_a_tpc_2_go_0123456789abcdef")
}

func TestWaitingIsReportedAfterAWhile(t *testing.T) {
	w := newWorld(t)
	dog := w.watchdog()
	w.start("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	if alerts := scan(dog); alerts != "" {
		t.Fatal("reported at once", alerts)
	}
	time.Sleep(1100 * time.Millisecond)
	alerts := scan(dog)
	if !strings.Contains(alerts, "no-worker") || !strings.Contains(alerts, "unclaimed") || dog.gauges["unclaimed_turns"] != 1 {
		t.Fatal(alerts, dog.gauges)
	}
	w.claim("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	w.ok(w.ledger("worker").Report(w.ctx, fleet.Ready, 3))
	w.ok(w.ledger("leaving").Report(w.ctx, fleet.Draining, 5))
	if alerts = scan(dog); alerts != "" || dog.gauges["slots_free"] != 3 || dog.gauges["workers_draining"] != 1 {
		t.Fatal(alerts, dog.gauges)
	}
}

func TestEventsThatNobodyTakes(t *testing.T) {
	w := newWorld(t)
	dog := w.watchdog()
	w.turn("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", "running", `{"epoch":1}`, false)
	scan(dog)
	for i := range mostTries {
		if alerts := scan(dog); strings.Contains(alerts, "undelivered") {
			t.Fatal("reported after", i)
		}
		event, err := w.ledger("worker").NextEvent(w.ctx, time.Minute)
		w.ok(err)
		w.ok(event.Delay(w.ctx, 0))
	}
	if alerts := scan(dog); !strings.Contains(alerts, "undelivered") {
		t.Fatal(alerts)
	}
}

func TestProbesAndMetrics(t *testing.T) {
	w := newWorld(t)
	broken := errors.New("broken")
	dog := w.watchdog(Check{Name: "extra", Run: func(ctx context.Context, w *Watchdog) error {
		w.Raise(ctx, "odd", "something is odd")
		return broken
	}})
	scan(dog)
	server := httptest.NewServer(dog.Handler())
	defer server.Close()
	get := func(path string) int {
		reply, err := http.Get(server.URL + path)
		w.ok(err)
		reply.Body.Close()
		return reply.StatusCode
	}
	if get("/healthz") != 200 || get("/readyz") != 200 || get("/metrics") != 404 || get("/internal/v1/metrics") != 404 {
		t.Fatal("wrong probes")
	}
	out := httptest.NewRecorder()
	dog.Metrics.Handler().ServeHTTP(out, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	text := out.Body.String()
	for _, line := range []string{
		`agent_runtime_watchdog_check_errors_total{engine="go-v1"} 1`, `agent_runtime_watchdog_workers_ready{engine="go-v1"} 0`, `agent_runtime_watchdog_alerts{check="extra",engine="go-v1"} 1`,
		`agent_runtime_watchdog_queued_turns{engine="go-v1"} `, `agent_runtime_watchdog_unconfirmed_turns{engine="go-v1"} `,
	} {
		if !strings.Contains(text, line) {
			t.Fatal(line, text)
		}
	}
	// A check that never succeeds makes the replica unready.
	dog.checks[len(dog.checks)-1].healthy = time.Now().Add(-2 * time.Minute)
	if get("/readyz") != 503 {
		t.Fatal("still ready")
	}
}

func TestTracesThatNobodyWrites(t *testing.T) {
	w := newWorld(t)
	dog := w.watchdog(Traces(w.db, w.dep))
	set := ledger.TraceIndex(w.dep, durable.Partition("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef"))[4]
	ended := func(ago time.Duration) {
		w.ok(w.db.ZAdd(w.ctx, set, redis.Z{Member: "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", Score: float64(time.Now().Add(-ago).UnixMilli())}).Err())
	}
	ended(time.Minute)
	if alerts := scan(dog); strings.Contains(alerts, "overdue") || dog.gauges["traces_waiting"] != 1 || dog.counters["traces_requeued_total"] != 1 {
		t.Fatal(alerts, dog.gauges, dog.counters)
	}
	ended(10 * time.Minute)
	if alerts := scan(dog); !strings.Contains(alerts, "overdue") || dog.counters["traces_requeued_total"] != 1 {
		t.Fatal(alerts, dog.counters)
	}
}

func TestHowFullRedisIs(t *testing.T) {
	w := newWorld(t)
	dog := w.watchdog(Memory(w.db))
	scan(dog)
	if used := dog.gauges["redis_used_bytes"]; used < 1<<18 {
		t.Fatal(dog.gauges)
	}
	// The server of the tests has no limit, as a serverless service.
	if limit, shown := dog.gauges["redis_limit_bytes"]; shown {
		t.Fatal("a limit nobody set", limit)
	}
	for _, c := range []struct {
		info        string
		used, limit float64
	}{
		{"# Memory\r\nused_memory:3000\r\nused_memory_human:3K\r\nmaxmemory:5000\r\nmaxmemory_policy:noeviction\r\n", 3000, 5000},
		{"# Memory\r\nused_memory:3000\r\nmaxmemory:0\r\n", 3000, 0},
		{"# Memory\r\nused_memory:3000\r\n", 3000, 0},
		{"# Memory\r\n", 0, 0},
		{"", 0, 0},
	} {
		if used, limit := memory(c.info); used != c.used || limit != c.limit {
			t.Fatalf("%q: %v of %v", c.info, used, limit)
		}
	}
}

// A service may refuse the question, or answer without the number. That is no
// outage, and no reason to show an empty Redis.
func TestRedisThatDoesNotTellItsMemory(t *testing.T) {
	w := newWorld(t)
	for name, tell := range map[string]func(redis.Cmder) error{
		"refuses": func(redis.Cmder) error {
			return refusal("NOPERM this user has no permissions to run the 'info' command")
		},
		"is silent": func(cmd redis.Cmder) error {
			cmd.(*redis.StringCmd).SetVal("# Memory\r\nmaxmemory:0\r\n")
			return nil
		},
	} {
		db := redis.NewClient(w.db.Options())
		t.Cleanup(func() { _ = db.Close() })
		db.AddHook(answers{"info", tell})
		dog, lines := w.watchdog(Memory(db)), strings.Builder{}
		dog.Log = slog.New(slog.NewTextHandler(&lines, nil))
		alerts := scan(dog) + scan(dog)
		for _, gauge := range []string{"redis_used_bytes", "redis_limit_bytes"} {
			if value, shown := dog.gauges[gauge]; shown {
				t.Fatal(name, gauge, value)
			}
		}
		if strings.Contains(alerts, "memory") || dog.counters["check_errors_total"] != 0 {
			t.Fatal(name, alerts, dog.counters)
		}
		// Said once, or nobody learns why the number is missing.
		if strings.Count(lines.String(), "Redis does not tell how much memory it uses") != 1 {
			t.Fatal(name, lines.String())
		}
	}
}

// refusal is an error that Redis answers with.
type refusal string

func (r refusal) Error() string { return string(r) }
func (refusal) RedisError()     {}

// answers replaces what Redis says to one command.
type answers struct {
	command string
	tell    func(redis.Cmder) error
}

func (a answers) DialHook(next redis.DialHook) redis.DialHook { return next }
func (a answers) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return next
}
func (a answers) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error {
		if cmd.Name() != a.command {
			return next(ctx, cmd)
		}
		err := a.tell(cmd)
		cmd.SetErr(err)
		return err
	}
}

// wait parks a turn without a limit.
func (w *world) wait(id string) {
	w.t.Helper()
	c := w.claim(id)
	_, err := c.Signals(w.ctx)
	w.ok(err)
	w.ok(c.Enter(w.ctx, "p", time.Time{}, ledger.Change{}))
	w.ok(c.Wait(w.ctx))
}

func TestATurnWhoseOperationIsOverIsNotLeftWaiting(t *testing.T) {
	w := newWorld(t)
	dog := w.watchdog()
	all := []string{"op_1798459200000_agt_a_tpc_waits_go_0123456789abcdef", "op_1798459200000_agt_a_tpc_ended_go_0123456789abcdef", "op_1798459200000_agt_a_tpc_deleted_go_0123456789abcdef", "op_1798459200000_agt_a_tpc_topic_go_0123456789abcdef", "op_1798459200000_agt_a_tpc_held_go_0123456789abcdef", "op_1798459200000_agt_a_tpc_early_go_0123456789abcdef"}
	for _, id := range all {
		w.turn(id, "waiting_for_human", `{"generation":1,"epoch":1}`, true)
		if id != "op_1798459200000_agt_a_tpc_early_go_0123456789abcdef" {
			w.wait(id)
		}
	}
	w.exec(`UPDATE agent_operations SET status = 'done' WHERE id = 'op_1798459200000_agt_a_tpc_ended_go_0123456789abcdef'`)
	w.exec(`DELETE FROM agent_operations WHERE id IN ('op_1798459200000_agt_a_tpc_deleted_go_0123456789abcdef', 'op_1798459200000_agt_a_tpc_early_go_0123456789abcdef')`)
	w.exec(`DELETE FROM topics WHERE id = 'tpc_op_1798459200000_agt_a_tpc_topic_go_0123456789abcdef'`)
	// A worker has this one, and finds out by itself.
	_, err := w.ledger("host").Signal(w.ctx, ledger.Signal{Turn: "op_1798459200000_agt_a_tpc_held_go_0123456789abcdef", ID: "d", Kind: ledger.Decision, Subject: "a", Body: []byte("d")})
	w.ok(err)
	held := w.claim("op_1798459200000_agt_a_tpc_held_go_0123456789abcdef")
	w.exec(`DELETE FROM agent_operations WHERE id = 'op_1798459200000_agt_a_tpc_held_go_0123456789abcdef'`)
	rows := `SELECT string_agg(to_jsonb(o)::text, ',' ORDER BY id) FROM agent_operations o`
	before := w.read(rows)
	for range 2 {
		scan(dog)
	}
	if n := dog.counters["orphaned_turns_total"]; n != 3 {
		t.Fatal(n, "were found")
	}
	if w.read(rows) != before {
		t.Fatal("the watchdog changed the database")
	}
	w.ok(held.Release(w.ctx, 0, false))
	for _, id := range all {
		c, err := w.ledger("worker").Take(w.ctx, id)
		w.ok(err)
		if (c == nil) != (id == "op_1798459200000_agt_a_tpc_waits_go_0123456789abcdef") {
			t.Fatal(id, c)
		}
	}
}

func TestCatalogsStayWithTheirTurns(t *testing.T) {
	w := newWorld(t)
	dog, l := w.watchdog(), w.ledger("host")
	w.ok(l.SaveCatalog(w.ctx, "used", []byte("{}")))
	w.ok(l.SaveCatalog(w.ctx, "unused", []byte("{}")))
	keys, err := w.db.Keys(w.ctx, "agent:catalog:*:*used").Result()
	w.ok(err)
	key := func(hash string) string {
		for _, key := range keys {
			if strings.HasSuffix(key, ":"+hash) {
				return key
			}
		}
		t.Fatal("no " + hash)
		return ""
	}
	t.Cleanup(func() { w.db.Del(w.ctx, key("used"), key("unused")) })
	_, err = l.Start(w.ctx, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", "topic", "u", "used", []byte("start"))
	w.ok(err)
	w.exec(`INSERT INTO topics (id, user_id) VALUES ('tpc', 'u')`)
	w.exec(`INSERT INTO agent_operations (id, user_id, topic_id, status) VALUES ('op_1798459200000_agt_a_tpc_1_go_0123456789abcdef', 'u', 'tpc', 'waiting_for_human')`)
	w.wait("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
	for _, hash := range []string{"used", "unused"} {
		w.ok(w.db.Expire(w.ctx, key(hash), time.Minute).Err())
	}
	if alerts := scan(dog); strings.Contains(alerts, "catalog") {
		t.Fatal(alerts)
	}
	if ttl := w.db.TTL(w.ctx, key("used")).Val(); ttl < 24*time.Hour {
		t.Fatal("a turn that waits loses its catalog in", ttl)
	}
	if ttl := w.db.TTL(w.ctx, key("unused")).Val(); ttl > time.Minute {
		t.Fatal("kept without a turn for", ttl)
	}
	w.ok(w.db.Del(w.ctx, key("used")).Err())
	if alerts := scan(dog); !strings.Contains(alerts, "catalog") {
		t.Fatal(alerts)
	}
}

func TestLateResultsOfDevicesThatNobodyTakes(t *testing.T) {
	w := newWorld(t)
	dog := w.watchdog(Receipts(w.db, w.dep))
	prefix := durable.Prefix(w.dep, 3) + "device:"
	w.ok(w.db.HSet(w.ctx, prefix+"callbacks", "a", "{}").Err())
	w.ok(w.db.HSet(w.ctx, prefix+"retries", "a", mostTries-1).Err())
	if alerts := scan(dog); strings.Contains(alerts, "receipts") || dog.gauges["receipts_waiting"] != 1 {
		t.Fatal(alerts, dog.gauges)
	}
	w.ok(w.db.HSet(w.ctx, prefix+"retries", "a", mostTries).Err())
	if alerts := scan(dog); !strings.Contains(alerts, "receipts") {
		t.Fatal(alerts)
	}
}
