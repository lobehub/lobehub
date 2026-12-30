package engine

import (
	"context"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// secret is part of every row that the database refuses here. It may be in no
// error and in no line of the log.
const secret = "poison"

// refusing has the database refuse the rows of a table for which the condition
// holds. Its message quotes the row, as those of PostgreSQL can.
func (w *world) refusing(table, code, when string) {
	w.t.Helper()
	w.exec(fmt.Sprintf(`CREATE FUNCTION refuse_%[1]s() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
		RAISE EXCEPTION 'no place for %%', to_jsonb(NEW) USING ERRCODE = '%[2]s', DETAIL = 'Failing row contains %[3]s'; END $$`, table, code, secret))
	w.exec(fmt.Sprintf(`CREATE TRIGGER refuse BEFORE INSERT OR UPDATE ON %[1]s FOR EACH ROW WHEN (%[2]s) EXECUTE FUNCTION refuse_%[1]s()`, table, when))
}

func (w *world) crashed() string {
	return w.redis.HGet(context.Background(), state.HeadKey(w.dep, "op"), "crashes").Val()
}

// refused checks that the turn ended with the code of the database, and that
// nobody can read there what was refused.
func (w *world) refused(code string) {
	w.t.Helper()
	f := w.finished("error", "error")
	w.is(`"`+code+`"`, `SELECT error -> 'type' FROM agent_operations WHERE id = 'op'`)
	w.is(`["harness",false]`, `SELECT jsonb_build_array(error -> 'attribution', error -> 'retryable') FROM agent_operations WHERE id = 'op'`)
	w.equal(str(must(js.Parse(f.GetErrorJson())).(object).Get("type")), code)
	w.private(f.GetErrorJson())
	w.mu.Lock()
	for _, u := range w.shown {
		if u.Kind == "error" {
			w.private(string(js.Stringify(u.Data)))
		}
	}
	w.mu.Unlock()
	w.private(w.read(`SELECT jsonb_agg(error) FROM (SELECT error FROM messages UNION ALL SELECT error FROM agent_operations UNION ALL SELECT error FROM message_plugins) AS e`))
}

func (w *world) private(text string) {
	w.t.Helper()
	w.lines.mu.Lock()
	text += w.lines.text.String()
	w.lines.mu.Unlock()
	if strings.Contains(text, secret) {
		w.t.Fatalf("it quotes the row: %s", text)
	}
}

// answersFailed is the error type of every answer, in their order.
func (w *world) answersFailed(want string) {
	w.t.Helper()
	w.is(want, `SELECT jsonb_agg(error -> 'type' ORDER BY created_at, id) FROM messages WHERE role = 'assistant'`)
}

func TestAnAnswerThatIsRefusedEndsTheTurn(t *testing.T) {
	for _, code := range []string{"22023", "23514", "54000"} {
		t.Run(code, func(t *testing.T) {
			w := newWorld(t)
			w.refusing("messages", code, `NEW.content LIKE '%poison%'`)
			w.replies = []reply{says(secret)}
			w.start(w.request())
			w.engine()
			w.refused("pg_" + code)
			w.equal(len(w.requests), 1)
			w.answersFailed(`["pg_` + code + `"]`)
			w.is(`0.25`, `SELECT total_cost FROM agent_operations WHERE id = 'op'`)
		})
	}
}

// Nobody can tell which calls it made, so they get no rows.
func TestTheCallsOfARefusedAnswerLeaveNothing(t *testing.T) {
	w := newWorld(t)
	w.refusing("messages", "23514", `NEW.content LIKE '%poison%'`)
	w.replies = []reply{says(secret, `read {}`)}
	w.start(w.request())
	w.engine()
	w.refused("pg_23514")
	w.equal(len(w.calls), 0)
	w.is(`[["a1","assistant"],["q","user"]]`, `SELECT jsonb_agg(jsonb_build_array(id, role) ORDER BY id) FROM messages`)
}

// The rest of the turn is stored as usual, and the call does not stay open.
func TestAResultThatIsRefusedEndsTheTurn(t *testing.T) {
	w := newWorld(t)
	w.refusing("messages", "23514", `NEW.content LIKE '%poison%'`)
	w.replies = []reply{says("looking", `read {}`), says("never")}
	w.tools["read"] = gives(secret)
	w.start(w.request())
	w.engine()
	w.refused("pg_23514")
	w.equal(len(w.requests), 1)
	w.is(`["looking","pg_23514"]`, `SELECT jsonb_build_array(content, error -> 'type') FROM messages WHERE id = 'a1'`)
	w.is(`["The result of this tool call could not be saved.","pg_23514"]`,
		`SELECT jsonb_build_array(m.content, p.error -> 'type') FROM messages m JOIN message_plugins p USING (id)`)
}

// A turn without a summary goes on, whatever the reason. So it did in the previous
// engine.
func TestASummaryThatIsRefusedIsDoneWithout(t *testing.T) {
	for name, one := range map[string]struct{ when, text string }{
		"opening": {`NEW.content = '...'`, "they talked"},
		"text":    {`NEW.content LIKE '%poison%'`, secret},
		// Nothing is left of it when it is stored.
		"nothing": {`false`, "\x00"},
	} {
		for _, code := range []string{"23514", "42501"} {
			t.Run(name+" "+code, func(t *testing.T) {
				w := newWorld(t)
				w.refusing("message_groups", code, one.when)
				w.start(w.long(func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
					if r.Summary {
						return says(one.text)(ctx, r)
					}
					return says("done")(ctx, r)
				}))
				w.engine()
				w.finished("done", "done")
				w.is(`0`, `SELECT count(*) FROM message_groups`)
				w.is(`0`, `SELECT count(*) FROM messages WHERE message_group_id IS NOT NULL`)
				w.equal(strings.Contains(w.sent(len(w.requests)-1), "user: 0 words"), true)
				w.private("")
			})
		}
	}
}

func TestAnApprovalThatIsRefusedEndsTheTurn(t *testing.T) {
	for name, one := range map[string]struct {
		table, when string
		decides     bool
	}{
		"card":     {"message_plugins", `NEW.intervention ->> 'status' = 'pending'`, false},
		"wait":     {"agent_operations", `NEW.status = 'waiting_for_human'`, false},
		"decision": {"message_plugins", `NEW.intervention ->> 'status' = 'approved'`, true},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.refusing(one.table, "23514", one.when)
			w.replies = []reply{says("", `remove {}`), says("never")}
			w.tools["remove"] = gives("removed")
			w.start(w.request())
			w.engine()
			if one.decides {
				w.approve("approve")
			}
			w.refused("pg_23514")
			w.equal(len(w.requests), 1)
			w.equal(len(w.calls), 0)
			w.answersFailed(`["pg_23514"]`)
			// Nobody is asked any more.
			w.is(`0`, `SELECT count(*) FROM message_plugins WHERE intervention ->> 'status' = 'pending'`)
		})
	}
}

// The message is not there, so nothing may hang on it: neither the next answer
// nor the next turn.
func TestAMessageThatIsRefusedEndsTheTurn(t *testing.T) {
	w := newWorld(t)
	w.refusing("messages", "23514", `NEW.content LIKE '%poison%'`)
	w.replies = []reply{says("", `read {}`), says("never")}
	w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		w.steer(secret)
		return gives("x")(ctx, r, receive)
	}
	w.start(w.request())
	w.engine()
	w.refused("pg_23514")
	w.answersFailed(`[null,"pg_23514"]`)
	w.is(`1`, `SELECT count(*) FROM messages WHERE id = (SELECT metadata #>> '{turnBranch,tailMessageId}' FROM topics)`)
}

// Whoever stops a turn has decided how it ends. One change that is refused then
// takes nothing else with it.
func TestAStopEndsATurnWhoseChangeIsRefused(t *testing.T) {
	w := newWorld(t)
	w.refusing("messages", "23514", `NEW.content LIKE 'Tool execution%' AND NEW.metadata #>> '{turnAction,actionId}' = 'a1/0'`)
	w.replies = []reply{says("", `remove {}`, `remove {"path":"b"}`)}
	w.start(w.request())
	w.engine()
	event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested)
	w.stop()
	w.finished("interrupted", "interrupted")
	w.is(`["","Tool execution was aborted by user."]`, `SELECT jsonb_agg(content ORDER BY metadata #>> '{turnAction,actionId}') FROM messages WHERE role = 'tool'`)
}

// Somebody repairs the deployment, and the turn goes on where it was.
func TestATurnSurvivesAMissingRight(t *testing.T) {
	w := newWorld(t)
	w.tryAgain = []time.Duration{0, 200 * time.Millisecond, 200 * time.Millisecond, time.Second, time.Second}
	w.exec(`REVOKE UPDATE ON messages FROM lobehub_agent_runtime`)
	w.replies = []reply{says("done")}
	w.start(w.request())
	w.engine()
	w.until("some tries", func() bool { return w.crashed() == "3" })
	w.exec(`GRANT UPDATE ON messages TO lobehub_agent_runtime`)
	w.finished("done", "done")
	w.equal(len(w.requests), 1)
	w.is(`"done"`, `SELECT content FROM messages WHERE id = 'a1'`)
}

func TestAMissingRightEndsTheTurnAfterItsTries(t *testing.T) {
	w := newWorld(t)
	w.exec(`REVOKE UPDATE ON messages FROM lobehub_agent_runtime`)
	w.replies = []reply{says("done")}
	w.start(w.request())
	w.engine()
	w.refused("pg_42501")
	w.equal(len(w.requests), 1)
}

// It is given up like one that keeps losing its workers: the last try does not
// wait again.
func TestAWaitWithoutARightEndsAfterItsTries(t *testing.T) {
	w := newWorld(t)
	w.refusing("agent_operations", "42501", `NEW.status = 'waiting_for_human'`)
	w.replies = []reply{says("", `remove {}`)}
	w.start(w.request())
	w.engine()
	w.finished("abandoned", "lease_expired")
	w.is(`0`, `SELECT count(*) FROM message_plugins WHERE intervention ->> 'status' = 'pending'`)
}

func TestAStopEndsATurnWithoutARight(t *testing.T) {
	for name, when := range map[string]string{"answer": `NEW.content = 'done'`, "wait": `NEW.status = 'waiting_for_human'`} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.tryAgain = []time.Duration{time.Hour}
			w.replies = []reply{says("done")}
			table := "messages"
			if name == "wait" {
				table, w.replies = "agent_operations", []reply{says("", `remove {}`)}
			}
			w.refusing(table, "42501", when)
			w.start(w.request())
			w.engine()
			w.until("a wait", func() bool { return w.crashed() == "1" })
			w.stop()
			w.finished("interrupted", "interrupted")
			w.equal(len(w.requests), 1)
		})
	}
}

// An error inside of the database can pass, or come back for this row for ever.
func TestAnInternalErrorOfTheDatabase(t *testing.T) {
	t.Run("passes", func(t *testing.T) {
		w := newWorld(t)
		w.exec(`CREATE SEQUENCE tries`)
		w.exec(`GRANT USAGE ON SEQUENCE tries TO lobehub_agent_runtime`)
		w.exec(`CREATE FUNCTION flaky() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
			IF nextval('tries') < 3 THEN RAISE EXCEPTION 'tuple concurrently updated' USING ERRCODE = 'XX000'; END IF; RETURN NEW; END $$`)
		w.exec(`CREATE TRIGGER flaky BEFORE UPDATE ON messages FOR EACH ROW WHEN (NEW.content = 'done') EXECUTE FUNCTION flaky()`)
		w.tryAgain = []time.Duration{time.Hour} // It is no crash.
		w.replies = []reply{says("done")}
		w.start(w.request())
		w.engine()
		w.finished("done", "done")
	})
	t.Run("stays", func(t *testing.T) {
		w := newWorld(t)
		w.refusing("messages", "XX000", `NEW.content LIKE '%poison%'`)
		w.replies = []reply{says(secret)}
		w.start(w.request())
		w.engine()
		w.refused("pg_XX000")
		w.equal(len(w.requests), 1)
	})
}

// What cannot be stored about the end is left out, so that the conversation is
// free again.
func TestAnEndThatIsRefusedIsStoredWithoutItsDetails(t *testing.T) {
	for _, code := range []string{"22003", "42501"} {
		t.Run(code, func(t *testing.T) {
			w := newWorld(t)
			w.refusing("agent_operations", code, `NEW.completed_at IS NOT NULL AND NEW.usage IS NOT NULL`)
			w.record()
			w.replies = []reply{says("done")}
			w.start(w.request())
			w.engine()
			w.finished("done", "done")
			w.is(`true`, `SELECT trace_s3_key IS NOT NULL FROM agent_operations WHERE id = 'op'`)
			w.is(`"done"`, `SELECT content FROM messages WHERE id = 'a1'`)
			w.is(`["unread",null,"a1",5]`, `SELECT jsonb_build_array(status, metadata #> '{turnBranch,activeTurnId}', metadata #> '{turnBranch,tailMessageId}', metadata #> '{turnBranch,historyRev}') FROM topics`)
			w.private("")
		})
	}
	t.Run("error", func(t *testing.T) {
		w := newWorld(t)
		w.refusing("agent_operations", "22023", `NEW.error::text LIKE '%poison%'`)
		w.replies = []reply{func(context.Context, *Request) (*modelruntime.Completion, error) {
			return nil, &modelruntime.Failure{Type: "InvalidProviderAPIKey", Message: secret, Detail: js.Obj("errorType", "InvalidProviderAPIKey", "message", secret)}
		}}
		w.start(w.request())
		w.engine()
		w.finished("error", "error")
		w.is(`"InvalidProviderAPIKey"`, `SELECT error -> 'type' FROM agent_operations WHERE id = 'op'`)
	})
}

// The parent hears of it like of any other failure of a child, and goes on.
func TestAParentGoesOnWhenItsChildIsRefused(t *testing.T) {
	w := newWorld(t)
	w.refusing("messages", "23514", `NEW.content LIKE '%poison%'`)
	w.exec(`INSERT INTO threads (id, type, topic_id, user_id, status, metadata) VALUES ('thd', 'isolation', 'tpc', 'u', 'processing', '{"operationId":"op2","turnBranch":{"id":"b2","activeTurnId":"op2","historyRev":1}}')`)
	w.exec(`INSERT INTO messages (id, role, content, user_id, topic_id, thread_id) VALUES ('q2', 'user', 'go', 'u', 'tpc', 'thd'), ('a2', 'assistant', '...', 'u', 'tpc', 'thd')`)
	w.exec(`INSERT INTO agent_operations (id, user_id, topic_id, thread_id, parent_operation_id, status, started_at, metadata) VALUES ('op2', 'u', 'tpc', 'thd', 'op', 'running', now(), '{"turn":{"generation":1}}')`)
	var parent atomic.Int32
	w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		if r.Turn == "op2" {
			return says(secret)(ctx, r)
		}
		if parent.Add(1) == 1 {
			return says("", `write {}`)(ctx, r)
		}
		return says("done")(ctx, r)
	}}
	w.tools["write"] = child(`{"threadId":"thd","status":"running"}`)
	w.start(w.request())
	w.engine()
	event(w, (*agentruntimev1.TurnEvent).GetParked)

	r := w.request()
	r.TurnId, r.UserMessageId, r.AssistantMessageId = "op2", "q2", "a2"
	r.Scope.ThreadId, r.Scope.ParentTurnId, r.Scope.BranchId = proto.String("thd"), proto.String("op"), "b2"
	w.start(r)
	ended := event(w, (*agentruntimev1.TurnEvent).GetFinished)
	w.equal(ended.GetStatus(), "error")
	w.private(ended.GetErrorJson())
	w.is(`["error","pg_23514"]`, `SELECT jsonb_build_array(status, error -> 'type') FROM agent_operations WHERE id = 'op2'`)
	w.is(`["failed",null,"pg_23514"]`, `SELECT jsonb_build_array(status, metadata #> '{turnBranch,activeTurnId}', metadata #> '{error,type}') FROM threads`)
	w.mu.Lock()
	w.events = nil
	w.mu.Unlock()
	w.signal("r", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{
		DispatchId: "a1/0", Content: "it failed", ErrorJson: ended.GetErrorJson(), StateJson: `{"status":"failed"}`, MetadataJson: `{"mergeState":true}`,
	}}})
	w.finished("done", "done")
}

// A worker can die at any moment of this as well.
func TestARefusalSurvivesTheEndOfAWorker(t *testing.T) {
	nothing := func(*world) {}
	t.Run("result", func(t *testing.T) {
		survives(t, func(w *world) *agentruntimev1.StartRequest {
			w.refusing("messages", "23514", `NEW.content LIKE '%poison%'`)
			w.replies = []reply{byHistory(says("", `read {}`), says("never"))}
			w.tools["read"] = gives(secret)
			return w.request()
		}, nothing, "error", "error")
	})
	t.Run("wait", func(t *testing.T) {
		survives(t, func(w *world) *agentruntimev1.StartRequest {
			w.refusing("agent_operations", "23514", `NEW.status = 'waiting_for_human'`)
			w.replies = []reply{says("", `remove {}`)}
			return w.request()
		}, nothing, "error", "error")
	})
	t.Run("summary", func(t *testing.T) {
		survives(t, func(w *world) *agentruntimev1.StartRequest {
			w.refusing("message_groups", "23514", `NEW.content = 'they talked'`)
			return w.long(byHistory(says("done")))
		}, nothing, "done", "done")
	})
	t.Run("end", func(t *testing.T) {
		survives(t, func(w *world) *agentruntimev1.StartRequest {
			w.refusing("agent_operations", "22003", `NEW.completed_at IS NOT NULL AND NEW.usage IS NOT NULL`)
			w.replies = []reply{says("done")}
			return w.request()
		}, nothing, "done", "done")
	})
}

// Workers from before this one went on with a summary before it was stored.
func TestDroppingTheSummaryOfAnOlderWorkerFreesItsMessages(t *testing.T) {
	one := &turn{writes: []write{{Summarized: &summaryText{ID: "mg"}}}}
	one.dropWrite(nil)
	if len(one.writes) != 1 || one.writes[0].Ungroup != "mg" {
		t.Fatalf("%+v", one.writes)
	}
}
