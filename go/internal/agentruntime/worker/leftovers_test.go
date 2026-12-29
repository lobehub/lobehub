package worker

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/internal/agentruntime/watchdog"
	"github.com/lobehub/lobehub/go/internal/redisdb"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
)

// lifetimes are the keys that may stay after the work is done, and for how long
// at most. There are no others: every list is empty.
var lifetimes = []struct {
	name *regexp.Regexp
	most time.Duration
}{
	{regexp.MustCompile(`^agent:catalog:`), 7 * 24 * time.Hour},
	{regexp.MustCompile(`^agent:context:`), time.Hour},
	{regexp.MustCompile(`^agent:exec:v1:[^:]+:workers$`), 10 * time.Minute},
	{regexp.MustCompile(`^agent:trace:v1:[^:]+:checked$`), time.Minute},
	{regexp.MustCompile(`^agent:device-route:v1:[^:]+:{[^{}]+}:`), 24 * time.Hour},
	{regexp.MustCompile(`^agent:device:v1:[^:]+:{[^{}]+}:state$`), 72 * time.Hour},
	{regexp.MustCompile(`^agent:device:v1:[^:]+:{[^{}]+}:session:`), 5 * time.Minute},
	{regexp.MustCompile(`^agent:device:v1:[^:]+:{[^{}]+}:(dispatch:[^:]+|call:[^:]+:[^:]+|pending)$`), 48 * time.Hour},
}

// leftovers are the keys that Redis should not hold, with their time to live.
// The other tests use the same database, unless AGENT_RUNTIME_TEST_REDIS_ALONE is set.
func (l *lobehub) leftovers(db *redis.Client) (wrong []string) {
	l.t.Helper()
	pattern := l.pattern()
	if os.Getenv("AGENT_RUNTIME_TEST_REDIS_ALONE") != "" {
		pattern = "*"
	}
	ctx := context.Background()
	for keys := db.Scan(ctx, 0, pattern, 1000).Iterator(); keys.Next(ctx); {
		key := keys.Val()
		left := db.PTTL(ctx, key).Val()
		if left == -2 {
			continue // It is gone by now.
		}
		if !slices.ContainsFunc(lifetimes, func(one struct {
			name *regexp.Regexp
			most time.Duration
		}) bool {
			return one.name.MatchString(key) && left > 0 && left <= one.most
		}) {
			wrong = append(wrong, fmt.Sprintf("%s for %v", key, left))
		}
	}
	return wrong
}

// watchdogs start one after the other until done says so, because a check runs
// at the start and then rarely.
func (l *lobehub) watchdogs(db *redis.Client, what string, done func() bool) {
	l.t.Helper()
	quiet := slog.New(slog.DiscardHandler)
	turns, rows := state.New(db, state.Config{Deployment: l.config.Deployment, Worker: "watchdog"}), store.New(l.sql)
	for end := time.Now().Add(40 * time.Second); !done(); {
		if time.Now().After(end) {
			l.t.Fatalf("no %s\n%s", what, strings.Join(l.leftovers(db), "\n"))
		}
		// It asks a minute after the start whether a trace still has its turn.
		if record := state.TraceKeys(l.config.Deployment, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")[0]; db.HExists(context.Background(), record, "at:open").Val() {
			testredis.Due(l.t, db, state.Lists(db, l.config.Deployment).Key("open"), "open", record, "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", 1)
		}
		dog, err := watchdog.New(watchdog.Config{Ledger: turns, Store: rows, Engine: engine.New(turns, engine.Config{Store: rows, Log: quiet}), Log: quiet,
			Checks: []watchdog.Check{watchdog.Traces(db, l.config.Deployment), watchdog.Receipts(db, l.config.Deployment)}})
		ok(l.t, err)
		ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		dog.Run(ctx)
		cancel()
	}
}

const operation = `SELECT coalesce((SELECT to_jsonb(o)::text FROM agent_operations o WHERE id = 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef'), 'none')`

// Redis holds the work that goes on and nothing else, however a turn ends.
func TestRedisIsEmptyAfterTheTurn(t *testing.T) {
	answer := func(w http.ResponseWriter, _ *http.Request) {
		send(w, `"delta":{"content":"Hello."}`, `"delta":{},"finish_reason":"stop"`)
		finish(w)
	}
	for _, test := range []struct {
		name string
		// parked says that the turn waits for an approval, then changes comes.
		parked bool
		then   func(l *lobehub, w *worker, db *redis.Client)
		// before replaces the ordinary start.
		before   func(l *lobehub, turns *state.Ledger)
		provider http.HandlerFunc
		device   bool
		status   string
		// same says that the row of the operation does not change any more.
		same bool
	}{
		{name: "it is done", provider: answer, status: "done"},
		{name: "a device was used", device: true, status: "done"},
		{name: "the user stops it", status: "interrupted", provider: func(w http.ResponseWriter, r *http.Request) {
			send(w, `"delta":{"content":"Hello"}`)
			<-r.Context().Done()
		}, then: func(l *lobehub, w *worker, _ *redis.Client) {
			for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
				l.mu.Lock()
				n := len(l.bodies)
				l.mu.Unlock()
				if n > 0 {
					break
				}
			}
			// A message that it does not take in any more goes back with the end.
			for _, signal := range []*agentruntimev1.SignalRequest{
				{SignalId: "steer", Kind: &agentruntimev1.SignalRequest_Steer{Steer: &agentruntimev1.Steer{Id: "s", Text: "and now?"}}},
				{SignalId: "stop", Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{}}},
			} {
				signal.TurnId, signal.ActorId = "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", "u"
				_, err := w.client.Signal(l.t.Context(), signal)
				ok(l.t, err)
			}
		}},
		{name: "it fails", status: "error", provider: func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			fmt.Fprint(w, `{"error":{"message":"wrong key","type":"invalid_request_error"}}`)
		}},
		{name: "it keeps losing its worker", status: "abandoned", before: func(l *lobehub, turns *state.Ledger) {
			for range state.MaxCrashes {
				claim, err := turns.Take(context.Background(), "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
				ok(l.t, err)
				if claim == nil {
					l.t.Fatal("not due")
				}
				l.expire("op_1798459200000_agt_a_tpc_1_go_0123456789abcdef")
			}
		}},
		{name: "its state is lost", parked: true, status: "abandoned", then: func(l *lobehub, _ *worker, db *redis.Client) {
			ctx := context.Background()
			keys, err := db.Keys(ctx, "agent:exec:v1:"+l.config.Deployment+":{op_1798459200000_agt_a_tpc_1_go_0123456789abcdef}:*").Result()
			ok(l.t, err)
			ok(l.t, db.Del(ctx, keys...).Err())
			// It is looked at once it is a minute old.
			l.exec(`UPDATE agent_operations SET created_at = now() - interval '10 minutes'`)
		}},
		{name: "its operation is deleted", parked: true, same: true, status: "error", then: func(l *lobehub, _ *worker, _ *redis.Client) {
			l.exec(`DELETE FROM agent_operations`)
		}},
		{name: "its operation ended elsewhere", parked: true, same: true, status: "interrupted", then: func(l *lobehub, _ *worker, _ *redis.Client) {
			l.exec(`UPDATE agent_operations SET status = 'interrupted', completion_reason = 'interrupted', completed_at = now()`)
		}},
		{name: "its topic is deleted", parked: true, status: "error", then: func(l *lobehub, _ *worker, _ *redis.Client) {
			l.exec(`DELETE FROM topics`)
		}},
	} {
		t.Run(test.name, func(t *testing.T) {
			l := newLobehub(t)
			recordings, finished := l.buckets()
			l.config.recheck = time.Second
			db, err := redisdb.Open(l.config.RedisURL, l.config.Deployment, 2)
			ok(t, err)
			t.Cleanup(func() { db.Close() })
			turns := state.New(db, state.Config{Deployment: l.config.Deployment, Worker: "test", Waits: []time.Duration{}})

			l.provider = test.provider
			var laptop *laptop
			request := l.request()
			if test.device {
				laptop = l.laptop()
				request = l.deviceRequest()
			}
			catalog := `{"unused":[]}`
			hash := sha256.Sum256([]byte(catalog))
			request.Toolset.CatalogHash, request.Toolset.CatalogJson = hex.EncodeToString(hash[:]), catalog
			request.Trace = recorded()
			if test.parked {
				l.provider = func(w http.ResponseWriter, _ *http.Request) {
					send(w, `"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"math____add____builtin","arguments":"{}"}}]}`, `"delta":{},"finish_reason":"tool_calls"`)
					finish(w)
				}
				request.Approval.Mode = "manual"
				tool := request.Toolset.Tools[0]
				tool.ManifestJson = strings.Replace(tool.ManifestJson, `"name":"add"`, `"name":"add","humanIntervention":"required"`, 1)
			}
			w := l.worker()
			if test.before != nil {
				// The test takes the turn before the worker sees it.
				w.kill()
				<-w.done
			}
			_, err = w.client.Start(t.Context(), request)
			ok(t, err)
			if test.before != nil {
				test.before(l, turns)
				w = l.worker()
			}
			if test.device {
				laptop.answer(laptop.next("tool_call_request").RequestID, `{"content":"built","success":true,"state":{"exitCode":0}}`)
			}
			if test.parked {
				for end := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
					if view, err := turns.Inspect(t.Context(), "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef"); err != nil || view.Phase == "parked" {
						ok(t, err)
						break
					} else if time.Now().After(end) {
						t.Fatal("it does not wait:", view.Phase)
					}
				}
				// It is left alone while its operation waits.
				once := false
				l.watchdogs(db, "", func() bool { was := once; once = true; return was })
				if view, err := turns.Inspect(t.Context(), "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef"); err != nil || view.Phase != "parked" || view.Epoch != 1 {
					t.Fatal("a turn that waits was disturbed", view, err)
				}
			}
			if test.then != nil {
				test.then(l, w, db)
			}
			row := l.read(operation)

			ended := func() (all []*agentruntimev1.Finished) {
				l.mu.Lock()
				defer l.mu.Unlock()
				for _, e := range l.events {
					if e.GetFinished() != nil {
						all = append(all, e.GetFinished())
					}
				}
				return all
			}
			l.watchdogs(db, "end", func() bool { return len(ended()) > 0 })
			// The host adds this after the end.
			_, err = w.client.AttachTrace(t.Context(), &agentruntimev1.AttachTraceRequest{TurnId: "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", EventId: "e", ResultJson: `[{"type":"signal"}]`})
			ok(t, err)
			l.watchdogs(db, "clean Redis", func() bool { return len(l.leftovers(db)) == 0 })

			if all := ended(); len(all) != 1 || all[0].GetStatus() != test.status {
				t.Errorf("%v, want %s once", all, test.status)
			}
			if now := l.read(operation); test.same && now != row {
				t.Errorf("the operation was %s\nand is now   %s", row, now)
			} else if !test.same && !strings.Contains(now, `"status": "`+test.status+`"`) {
				t.Error(now)
			}
			if left := recordings.Keys(""); len(left) != 0 {
				t.Errorf("recordings stay: %q", left)
			}
			if test.before == nil && len(finished.Keys("")) != 1 {
				t.Errorf("finished traces: %q", finished.Keys(""))
			}
		})
	}
}
