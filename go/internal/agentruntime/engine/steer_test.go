package engine

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

const asked = "system: Be brief.\nuser: hi\nassistant:  +1\ntool: "

// finishEarly asks the turn to make room for an entry. The ID differs when a
// later message is the reason.
func (w *world) finishEarly(id string) {
	w.t.Helper()
	w.signal(id, &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_FinishEarly{FinishEarly: &agentruntimev1.FinishEarly{EntryId: "entry"}}})
}

// waits runs a turn, maybe a child, until it waits for an answer. Read goes on
// after it, and meanwhile runs while it does.
func (w *world) waits(call, parent string, meanwhile func()) (kill func()) {
	w.t.Helper()
	w.replies = []reply{says("", call), says("", `read {}`), says("done")}
	w.tools["remove"] = gives("removed")
	w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		if meanwhile != nil {
			meanwhile()
		}
		return gives("x")(ctx, r, receive)
	}
	r := w.request()
	if parent != "" {
		r.Scope.ParentTurnId = &parent
	}
	w.start(r)
	_, kill = w.engine()
	w.until("a waiting turn", func() bool { return len(w.shown) > 0 && w.shown[len(w.shown)-1].Kind == "left" })
	return kill
}

// left are the messages the turn gave back.
func left(f *agentruntimev1.Finished) string {
	out := ""
	for _, one := range f.GetSteers() {
		out += one.GetId() + " "
	}
	return out
}

// A decision started another run in the previous engine, and messages stayed
// with the run they were sent to. So they wait for the turn after this one.
func TestMessagesBeforeADecisionWaitForTheNextTurn(t *testing.T) {
	for kind, result := range map[string]string{
		"approve":         "removed",
		"reject_continue": "User reject this tool calling without reason",
		"answer":          "",
		"skip":            "",
	} {
		t.Run(kind, func(t *testing.T) {
			w := newWorld(t)
			w.waits(`remove {}`, "", nil)
			w.steer("meanwhile")
			w.finishEarly("e")
			time.Sleep(300 * time.Millisecond)
			w.equal(len(w.requests), 1) // They do not wake the turn either.
			w.approve(kind)
			f := w.finished("done", "done")
			w.equal(w.sent(1), asked+result)
			w.equal(w.sent(2), asked+result+"\nassistant:  +1\ntool: x")
			w.equal(left(f), "meanwhile ")
			w.equal(f.GetFinishEarlyEntryId(), "entry")
		})
	}
}

// Something new makes the turn look at all that waits, in the order it came.
func TestMessagesAfterADecision(t *testing.T) {
	const after = asked + "removed\nassistant:  +1\ntool: x"
	for name, one := range map[string]struct {
		before, later func(w *world)
		last, left    string
		requests      int
	}{
		"joins":                  {nil, func(w *world) { w.steer("new") }, after + "\nuser: new", "", 3},
		"brings the earlier one": {func(w *world) { w.steer("old") }, func(w *world) { w.steer("new") }, after + "\nuser: old\n\nnew", "", 3},
		"needs its own turn":     {nil, func(w *world) { w.finishEarly("e") }, asked + "removed", "", 2},
		"the earlier one needs its own turn": {
			func(w *world) { w.finishEarly("e") }, func(w *world) { w.finishEarly("e:new") }, asked + "removed", "", 2,
		},
		"needs its own turn after the earlier one": {
			func(w *world) { w.steer("old") }, func(w *world) { w.finishEarly("e") }, after + "\nuser: old", "", 3,
		},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.waits(`remove {}`, "", func() { one.later(w) })
			if one.before != nil {
				one.before(w)
			}
			w.approve("approve")
			f := w.finished("done", "done")
			w.equal(len(w.requests), one.requests)
			w.equal(w.sent(one.requests-1), one.last)
			w.equal(left(f), one.left)
		})
	}
}

// A message sent right after a refusal is there for the first request.
func TestAMessageRightAfterARefusal(t *testing.T) {
	w := newWorld(t)
	kill := w.waits(`remove {}`, "", nil)
	event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested)
	kill() // Nobody works on the turn meanwhile.
	w.approve("reject_continue")
	w.steer("new")
	w.engine()
	w.finished("done", "done")
	w.equal(w.sent(1), asked+"User reject this tool calling without reason\nuser: new")
}

// Nobody starts another turn for a child, so it takes them in before it ends.
func TestAChildTakesInAllMessages(t *testing.T) {
	w := newWorld(t)
	w.waits(`remove {}`, "op0", nil)
	w.steer("meanwhile")
	w.approve("approve")
	w.equal(left(w.finished("done", "done")), "")
	w.equal(w.sent(3), asked+"removed\nassistant:  +1\ntool: x\nassistant: done\nuser: meanwhile")
}

// A message is stored where the user looks, which only LobeHub knows. The turn
// goes on below it, and the model reads it all the same. A host that cannot say
// for a moment is asked again, and with one from before the question the message
// follows the turn. It is never lost.
func TestAMessageIsStoredWhereTheUserLooks(t *testing.T) {
	busy := connect.NewError(connect.CodeUnavailable, errors.New("no database"))
	for name, one := range map[string]struct {
		anchor func(asked int) (string, error)
		parent string
		asked  int
	}{
		"on another branch": {func(int) (string, error) { return "x", nil }, "x", 1},
		"a busy host": {func(asked int) (string, error) {
			if asked < 3 {
				return "", busy
			}
			return "x", nil
		}, "x", 3},
		"an older host": {func(int) (string, error) { return "", nil }, "a1", 1},
		"a host that says no": {func(int) (string, error) {
			return "", connect.NewError(connect.CodeInvalidArgument, errors.New("no"))
		}, "a1", 1},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.exec(`INSERT INTO messages (id, role, content, user_id, topic_id) VALUES ('x', 'assistant', 'shown', 'u', 'tpc')`)
			w.anchor = one.anchor
			w.replies = []reply{says("", `read {}`), says("done")}
			var once sync.Once
			w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				once.Do(func() { w.steer("more") })
				return gives("x")(ctx, r, receive)
			}
			w.start(w.request())
			w.engine()
			w.finished("done", "done")
			w.equal(w.sent(1), "system: Be brief.\nuser: hi\nassistant:  +1\ntool: x\nuser: more")
			w.is(fmt.Sprintf("%q", one.parent), `SELECT to_json(parent_id) FROM messages WHERE content = 'more'`)
			w.is(`"more"`, `SELECT to_json(above.content) FROM messages m JOIN messages above ON above.id = m.parent_id WHERE m.content = 'done'`)
			w.equal(w.anchored, one.asked)
		})
	}
}

// The next request after the results of calls that run elsewhere carries no
// message, unless the tool only waited for its input.
func TestMessagesWaitForResults(t *testing.T) {
	for name, joins := range map[string]bool{"held call": true, "another turn": false} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.tools["write"] = child(`{"threadId":"thd"}`)
			if joins {
				w.tools["write"] = func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
					return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: &agentruntimev1.Deferred{Reason: "input", RequestJson: `{"held":true}`}}})
				}
			}
			w.waits(`write {}`, "", nil)
			w.steer("meanwhile")
			time.Sleep(300 * time.Millisecond)
			w.equal(len(w.requests), 1)
			w.childSays(`{"status":"completed"}`)
			w.finished("done", "done")
			next, last := asked+"child says", "\nassistant:  +1\ntool: x"
			if joins {
				next += "\nuser: meanwhile"
			} else {
				last += "\nuser: meanwhile"
			}
			w.equal(w.sent(1), next)
			w.equal(w.sent(2), next+last)
		})
	}
}

// A turn that has said everything is done, also when it is stopped before the
// end is stored.
func TestAStopWhileTheEndIsStored(t *testing.T) {
	for _, parent := range []string{"", "parent"} {
		t.Run(parent, func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{says("done")}
			var once sync.Once
			w.look = func(u Update) {
				if u.Kind == "step_complete" {
					once.Do(func() {
						w.signal("s", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{Reason: "user"}}})
					})
				}
			}
			r := w.request()
			if parent != "" {
				r.Scope.ParentTurnId = &parent
			}
			w.start(r)
			w.engine()
			w.finished("done", "done")
			w.is(`"done"`, `SELECT content FROM messages WHERE id = 'a1'`)
		})
	}
}

// Whoever took a message back in time does not find it in the conversation.
func TestAMessageWithdrawnWhileItJoins(t *testing.T) {
	const after = asked + "x"
	for name, one := range map[string]struct {
		parent string
		sent   []string
		want   []string
	}{
		"one of two":              {"", []string{"back", "stays"}, []string{after + "\nuser: stays"}},
		"the only one":            {"", []string{"back"}, []string{after}},
		"one of two for a child":  {"op0", []string{"back", "stays"}, []string{after, after + "\nassistant: done\nuser: stays"}},
		"the only one of a child": {"op0", []string{"back"}, []string{after}},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			send := func() {
				for _, id := range one.sent {
					w.steer(id)
				}
			}
			var sent, withdrawn atomic.Bool
			w.replies = []reply{says("", `read {}`), says("done")}
			w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				if one.parent == "" {
					send()
					sent.Store(true)
				}
				return gives("x")(ctx, r, receive)
			}
			if one.parent != "" {
				w.replies[1] = func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
					if !sent.Load() {
						send()
						sent.Store(true)
					}
					return says("done")(ctx, r)
				}
			}
			// The turn asks this after it read which messages wait.
			w.allowing = func() {
				if sent.Load() && withdrawn.CompareAndSwap(false, true) {
					w.signal("w", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_WithdrawSteer{WithdrawSteer: &agentruntimev1.WithdrawSteer{Id: "back"}}})
				}
			}
			r := w.request()
			if one.parent != "" {
				r.Scope.ParentTurnId = &one.parent
			}
			w.start(r)
			w.engine()
			w.equal(left(w.finished("done", "done")), "")
			w.equal(withdrawn.Load(), true)
			w.equal(len(w.requests), 1+len(one.want))
			for i, want := range one.want {
				w.equal(w.sent(i+1), want)
			}
			w.is(`0`, `SELECT count(*) FROM messages WHERE content LIKE '%back%'`)
			w.is(fmt.Sprint(len(one.sent)-1), `SELECT count(*) FROM messages WHERE role = 'user' AND id <> 'q'`)
		})
	}
}

func TestSentAtInAnyZone(t *testing.T) {
	for zone, want := range map[string]string{
		"Asia/Singapore": `{"time":"2025-06-15T18:46:40+08:00","timezone":"Asia/Singapore"}`,
		"asia/singapore": `{"time":"2025-06-15T18:46:40+08:00","timezone":"asia/singapore"}`,
		"-03:30":         `{"time":"2025-06-15T07:16:40-03:30","timezone":"-03:30"}`,
		"Mars/Base":      `{"time":"2025-06-15T10:46:40+00:00","timezone":"UTC"}`,
		"":               `{"time":"2025-06-15T10:46:40+00:00","timezone":"UTC"}`,
	} {
		if got := string(js.Stringify(sentAt(1_749_984_400_000, zone))); got != want {
			t.Errorf("%s: %s", zone, got)
		}
	}
}
