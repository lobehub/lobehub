package engine

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// No step is left to end such a turn. Its thread takes no message before.
func TestAStopEndsATurnThatWaitsForAChild(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `write {}`)}
	w.tools["write"] = child(`{"threadId":"thd","status":"running"}`)
	w.start(w.request())
	w.engine()
	w.equal(event(w, (*agentruntimev1.TurnEvent).GetParked).GetStatus(), "waiting_for_async_tool")
	w.signal("s1", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{}}})
	w.equal(w.finished("interrupted", "interrupted").GetWaited(), true)
	w.is(`{"s":"interrupted","r":"interrupted","i":"async_tool","ended":true}`,
		`SELECT jsonb_build_object('s', status, 'r', completion_reason, 'i', interruption -> 'reason', 'ended', completed_at IS NOT NULL) FROM agent_operations WHERE id = 'op'`)
	w.equal(len(w.requests), 1)
}

// What a member of the group said follows everything its supervisor did, also
// what the supervisor did afterwards.
func TestAMemberSpeaks(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `write {}`), says("", `read {}`), says("done")}
	w.tools["read"] = gives("x")
	w.tools["write"] = func(_ context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: &agentruntimev1.Deferred{Reason: "child", ChildTurnId: "op2"}}})
	}
	w.start(w.request())
	w.engine()
	event(w, (*agentruntimev1.TurnEvent).GetParked)
	w.signal("r", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{
		DispatchId: "a1/0", Content: "spoke", Success: true,
		MessagesJson: `[{"id":"m1","role":"assistant","content":"I say 42.","agentId":"helper","parentId":"a1","createdAt":1767323046000,"metadata":{"orchestrationRole":"member"}}]`,
	}}})
	w.finished("done", "done")
	w.equal(w.sent(1), "system: Be brief.\nuser: hi\nassistant:  +1\ntool: spoke\nassistant: I say 42.")
	w.equal(w.sent(2), "system: Be brief.\nuser: hi\nassistant:  +1\ntool: spoke\nassistant:  +1\ntool: x\nassistant: I say 42.")
	w.is(`0`, `SELECT count(*) FROM messages WHERE id = 'm1'`) // The host stored it.
}

// The turn goes on below the call it waited for, also when others ran beside it:
// what a member of the group said hangs there too, and the page follows that row.
func TestTheAnswerFollowsTheCallThatWaited(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `read {}`, `write {"n":1}`, `write {"n":2}`, `read {}`), says("done")}
	w.tools["read"] = gives("x")
	w.tools["write"] = func(_ context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: &agentruntimev1.Deferred{Reason: "child", ChildTurnId: "op" + r.GetDispatchId()}}})
	}
	w.start(w.request())
	w.engine()
	event(w, (*agentruntimev1.TurnEvent).GetParked)
	for _, id := range []string{"a1/2", "a1/1"} {
		w.signal("r"+id, &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{DispatchId: id, Content: "result of " + id, Success: true}}})
	}
	w.finished("done", "done")
	w.is(`"result of a1/2"`, `SELECT p.content FROM messages m JOIN messages p ON p.id = m.parent_id WHERE m.content = 'done'`)
}

// A member put what its supervisor did so far into a summary. The supervisor goes
// on with the conversation as it is then, once nothing waits any more.
func TestAMemberSummarizesTheConversation(t *testing.T) {
	for _, calls := range [][]string{{"a1/0", "a1/1"}, {"a1/1", "a1/0"}} {
		t.Run(calls[1]+" ends last", func(t *testing.T) { aMemberSummarizes(t, calls[0], calls[1]) })
	}
}

func aMemberSummarizes(t *testing.T, first, last string) {
	w := newWorld(t)
	w.replies = []reply{says("", `write {"n":1}`, `write {"n":2}`), says("", `read {}`), says("done")}
	w.tools["read"] = gives("x")
	w.tools["write"] = func(_ context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: &agentruntimev1.Deferred{Reason: "child", ChildTurnId: "op" + r.GetDispatchId()}}})
	}
	w.start(w.request())
	w.engine()
	event(w, (*agentruntimev1.TurnEvent).GetParked)
	w.exec(`INSERT INTO messages (id, role, content, user_id, topic_id) VALUES ('m1', 'assistant', 'm1 says', 'u', 'tpc'), ('m2', 'assistant', 'm2 says', 'u', 'tpc')`)
	said := func(dispatch, metadata string, more ...string) {
		messages := `{"id":"g1","role":"compressedGroup","content":"They met."}`
		for _, id := range more {
			messages += `,{"id":"` + id + `","role":"assistant","content":"` + id + ` says","agentId":"helper","metadata":{"orchestrationRole":"member"}}`
		}
		w.signal("r"+dispatch, &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{
			DispatchId: dispatch, Content: "spoke", Success: true, MessagesJson: "[" + messages + "]", MetadataJson: metadata,
		}}})
	}
	// Results that arrive together are settled in the order of the calls.
	said(first, `{"mergeState":true,"wholeConversationAt":1}`, "m1")
	said(last, `{"mergeState":true,"wholeConversationAt":2}`, "m1", "m2")
	w.finished("done", "done")
	summary := strings.Split(w.sent(1), "\nassistant: m1 says")[0]
	w.equal(strings.Contains(summary, "They met."), true)
	w.equal(strings.Contains(summary, "user: hi"), false)
	w.equal(w.sent(1), summary+"\nassistant: m1 says\nassistant: m2 says")
	w.equal(w.sent(2), w.sent(1)+"\nassistant:  +1\ntool: x")
	// Both calls keep what the engine knows about them.
	w.is(`["a1/0","a1/1"]`, `SELECT jsonb_agg(metadata #>> '{turnAction,actionId}' ORDER BY metadata #>> '{turnAction,actionId}') FROM messages WHERE content = 'spoke'`)
	// The next answer follows the newest message that is still read.
	w.is(`"m2"`, `SELECT parent_id FROM messages WHERE id = (SELECT parent_id FROM messages WHERE content = 'x')`)
}

// The summary has only what came before the calls. The calls are still there,
// without the results that arrived together with it.
func TestAMemberSummarizesTheHistory(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `read {}`, `write {}`), says("done")}
	w.tools["read"] = gives("x")
	w.tools["write"] = func(_ context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: &agentruntimev1.Deferred{Reason: "child", ChildTurnId: "op2"}}})
	}
	w.start(w.request())
	w.engine()
	event(w, (*agentruntimev1.TurnEvent).GetParked)
	var rows []string
	w.ok(w.sql.QueryRow(context.Background(), `SELECT array_agg(id ORDER BY metadata #>> '{turnAction,actionId}') FROM messages WHERE role = 'tool'`).Scan(&rows))
	w.signal("r", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{
		DispatchId: "a1/1", Content: "spoke", Success: true, MetadataJson: `{"mergeState":true,"wholeConversationAt":1}`,
		MessagesJson: fmt.Sprintf(`[{"id":"g1","role":"compressedGroup","content":"They met."},{"id":"a1","role":"assistantGroup","content":"","children":[{"id":"a1","content":"","tools":[
			{"id":"c1","identifier":"files","apiName":"read","arguments":"{}","type":"builtin","result_msg_id":%q,"result":{"id":%[1]q,"content":""}},
			{"id":"c2","identifier":"files","apiName":"write","arguments":"{}","type":"builtin","result_msg_id":%q,"result":{"id":%[2]q,"content":"","state":{"status":"pending"}}}]}]}]`, rows[0], rows[1]),
	}}})
	w.finished("done", "done")
	w.equal(strings.Contains(w.sent(1), "They met."), true)
	w.equal(strings.HasSuffix(w.sent(1), "\nassistant:  +2\ntool: x\ntool: spoke"), true)
	w.is(fmt.Sprintf("%q", rows[1]), `SELECT parent_id FROM messages WHERE content = 'done'`)
}

func TestMembersOfAGroup(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `write {}`), says("done")}
	w.tools["write"] = func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: &agentruntimev1.Deferred{Reason: "child",
			RequestJson: `{"anchors":[{"id":"m1","toolCallId":"x1","childTurnId":"op_1"},{"id":"m2","toolCallId":"x2","childTurnId":"op_2"}]}`}}})
	}
	w.start(w.request())
	w.engine()
	event(w, (*agentruntimev1.TurnEvent).GetParked)
	// They belong to the row of the call, where the card and the page look for them.
	w.is(`["a1/0","a1/0"]`, `SELECT jsonb_agg(p.metadata #>> '{turnAction,actionId}') FROM messages m JOIN messages p ON p.id = m.parent_id WHERE m.id IN ('m1', 'm2') AND m.role = 'tool'`)
	w.is(`"a1"`, `SELECT DISTINCT p.parent_id FROM messages m JOIN messages p ON p.id = m.parent_id WHERE m.id IN ('m1', 'm2')`)
	for _, id := range []string{"m2", "m1", "a1/0"} {
		w.signal("r"+id, &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{DispatchId: id, Content: "result of " + id, Success: true}}})
	}
	w.finished("done", "done")
	w.is(`["result of m1","result of m2"]`, `SELECT jsonb_agg(content ORDER BY id) FROM messages WHERE id IN ('m1', 'm2')`)
	w.is(`"result of a1/0"`, `SELECT content FROM messages WHERE role = 'tool' AND id NOT IN ('m1', 'm2')`)
	w.equal(w.sent(1), "system: Be brief.\nuser: hi\nassistant:  +1\ntool: result of a1/0")
}

func TestLongHistoryIsSummarized(t *testing.T) {
	for _, fails := range []bool{false, true} {
		t.Run(fmt.Sprint(fails), func(t *testing.T) {
			w := newWorld(t)
			summaries := 0
			answer := func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
				if r.Summary {
					summaries++
					if fails {
						return nil, &modelruntime.Failure{Type: "ProviderBizError", Message: "no", Detail: js.Obj("errorType", "ProviderBizError")}
					}
					return says("they talked")(ctx, r)
				}
				return says("done")(ctx, r)
			}
			w.start(w.long(answer))
			w.engine()
			w.finished("done", "done")
			if summaries == 0 {
				t.Fatal("no summary was asked for")
			}
			last := w.sent(len(w.requests) - 1)
			w.equal(strings.Contains(last, "they talked"), !fails)
			w.equal(strings.Contains(last, "user: 0 words"), fails)
			if fails {
				w.is(`{"groups":0,"members":0}`, `SELECT jsonb_build_object('groups', (SELECT count(*) FROM message_groups), 'members', (SELECT count(*) FROM messages WHERE message_group_id IS NOT NULL))`)
			} else {
				w.is(`"they talked"`, `SELECT content FROM message_groups`)
				w.is(`true`, `SELECT count(*) > 10 FROM messages WHERE message_group_id IS NOT NULL`)
			}
		})
	}
}

// The empty answer counts towards the summary, but it must not follow itself.
func TestTheAnswerAfterTheFirstSummary(t *testing.T) {
	w := newWorld(t)
	var parents []string
	w.look = func(u Update) {
		if data, ok := u.Data.(object); ok && u.Kind == "stream_start" {
			parents = append(parents, js.AsString(obj(data.Get("assistantMessage")).Get("parentId")))
		}
	}
	w.start(w.long(func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		if r.Summary {
			return says("they talked")(ctx, r)
		}
		return says("done")(ctx, r)
	}))
	w.engine()
	w.finished("done", "done")
	w.is(`"they talked"`, `SELECT content FROM message_groups`)
	for _, parent := range parents {
		w.equal(parent != "a1" && parent != "", true)
	}
	w.equal(len(parents) > 0, true)
}

// The result of a child adds to what the row says about it, also when it comes
// before the call said that it waits.
func TestTheResultOfAChildAddsToItsRow(t *testing.T) {
	for _, early := range []bool{false, true} {
		t.Run(fmt.Sprint(early), func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{says("", `write {}`), says("done")}
			w.tools["write"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				if early {
					w.childSays(`{"status":"completed"}`)
					time.Sleep(200 * time.Millisecond)
				}
				return child(`{"threadId":"thd","status":"running"}`)(ctx, r, receive)
			}
			w.start(w.request())
			w.engine()
			if !early {
				event(w, (*agentruntimev1.TurnEvent).GetParked)
				w.childSays(`{"status":"completed"}`)
			}
			w.finished("done", "done")
			w.is(`{"threadId":"thd","status":"completed"}`, `SELECT state FROM message_plugins`)
			w.is(`"op2"`, `SELECT metadata #> '{turnAction,childTurnId}' FROM messages WHERE role = 'tool'`)
			w.equal(strings.Count(w.sent(1), "child says"), 1)
		})
	}
}

// The host marks the row as waiting before it starts the child. The previous
// engine keeps one row for such a call as well (parity.test.ts in the host).
func TestAChildThatCannotStartAnswersOnItsRow(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `write {}`), says("done")}
	w.tools["write"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		w.exec(`UPDATE message_plugins SET state = '{"status":"pending","background":true}' WHERE id = $1`, r.GetToolMessageId())
		return fails("thread table is locked")(ctx, r, receive)
	}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	w.is(`[["thread table is locked", {}, {"message": "thread table is locked"}]]`, `SELECT jsonb_agg(jsonb_build_array(content, coalesce(state, '{}'), message_plugins.error)) FROM messages JOIN message_plugins USING (id) WHERE role = 'tool'`)
	w.equal(strings.Count(w.sent(1), "tool: thread table is locked"), 1)
	w.equal(strings.Count(w.sent(1), "tool: "), 1)
}

// A supervisor that handed over says nothing after its members.
func TestAGroupCallThatEndsTheTurn(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `write {}`)}
	w.tools["write"] = child(`{"onComplete":"finish"}`)
	w.start(w.request())
	w.engine()
	event(w, (*agentruntimev1.TurnEvent).GetParked)
	w.childSays(`{"status":"completed"}`)
	w.finished("done", "done")
	w.equal(len(w.requests), 1)
}

func TestAChildIsStoppedWhenItsParentGivesUp(t *testing.T) {
	for what, reply1 := range map[string]reply{
		"waits": says("", `remove {}`),
		"runs":  says("", `write {}`),
		"thinks": func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
			<-ctx.Done()
			return nil, context.Cause(ctx)
		},
	} {
		t.Run(what, func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{reply1}
			w.tools["write"] = func(ctx context.Context, _ *agentruntimev1.ExecuteToolRequest, _ func(*agentruntimev1.ExecuteToolEvent) error) error {
				<-ctx.Done()
				return ctx.Err()
			}
			r := w.request()
			r.Limits = &agentruntimev1.TurnLimits{StopMs: time.Now().Add(700 * time.Millisecond).UnixMilli()}
			w.start(r)
			w.engine()
			f := event(w, (*agentruntimev1.TurnEvent).GetFinished)
			w.equal(f.GetStatus()+" "+f.GetReason(), "interrupted timeout")
			w.equal(f.GetWaited(), what == "waits")
			w.is(`{"s":"interrupted","r":"interrupted"}`, `SELECT jsonb_build_object('s', status, 'r', completion_reason) FROM agent_operations WHERE id = 'op'`)
		})
	}
}

// The messages of a summary that is not written yet are given back.
func TestATurnStoppedDuringASummary(t *testing.T) {
	w := newWorld(t)
	w.start(w.long(func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
		w.equal(r.Summary, true)
		w.is(`true`, `SELECT count(*) > 10 FROM messages WHERE message_group_id IS NOT NULL`)
		w.signal("s", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{Reason: "user"}}})
		<-ctx.Done()
		return nil, ctx.Err()
	}))
	w.engine()
	w.finished("interrupted", "interrupted")
	w.is(`{"groups":0,"members":0}`, `SELECT jsonb_build_object('groups', (SELECT count(*) FROM message_groups), 'members', (SELECT count(*) FROM messages WHERE message_group_id IS NOT NULL))`)
}
