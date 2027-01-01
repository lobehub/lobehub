package engine

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

func (w *world) deny(d *store.Denied) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.denied = d
}

// A share or an account that is closed while a turn runs ends the turn at its next
// step, the way a stop does: nobody is shown an error.
func TestAClosedShareStopsTheTurn(t *testing.T) {
	closed := &store.Denied{Reason: "The agent is no longer shared", Quiet: true}
	for name, c := range map[string]struct {
		during          string
		requests, calls int
		answers, result string
	}{
		"before it begins": {"", 0, 0, `[{"id":"a1","content":"...","stopped":true,"error":null}]`, `null`},
		"while the model asks for a tool": {"model", 1, 0, `[{"id":"a1","content":"Let me look.","stopped":true,"error":null}]`,
			`"Tool execution was aborted by user."`},
		"while a tool runs": {"tool", 1, 1, `[{"id":"a1","content":"Let me look.","stopped":true,"error":null}]`, `"found"`},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			if c.during == "" {
				w.denied = closed
			}
			w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
				if c.during == "model" {
					w.deny(closed)
				}
				return says("Let me look.", `read {}`)(ctx, r)
			}, says("never")}
			w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				if c.during == "tool" {
					w.deny(closed)
				}
				return gives("found")(ctx, r, receive)
			}
			w.start(w.request())
			w.engine()
			if f := w.finished("interrupted", "interrupted"); f.GetErrorJson() != "" {
				t.Errorf("the end reports %s", f.GetErrorJson())
			}
			w.equal(len(w.requests), c.requests)
			w.equal(len(w.calls), c.calls)
			w.is(c.answers, `SELECT jsonb_agg(jsonb_build_object('id', id, 'content', content, 'stopped', metadata -> 'interruptedMidStream', 'error', error) ORDER BY created_at) FROM messages WHERE role = 'assistant'`)
			w.is(c.result, `SELECT to_jsonb(max(content)) FROM messages WHERE role = 'tool'`)
			w.is(`null`, `SELECT error FROM agent_operations WHERE id = 'op'`)
			for _, u := range w.shown {
				if u.Kind == "error" {
					t.Errorf("people are shown %v", u.Data)
				}
			}
		})
	}
}

// A lost right and a deleted conversation are errors of different kinds: people are
// told to look at their key, or to open the conversation again.
func TestLostRights(t *testing.T) {
	const gone = "Conversation parent message a1 no longer exists. It was likely deleted while the operation was running."
	left, deleted := &store.Denied{Reason: "not a member"}, &store.Denied{Reason: "deleted", Gone: true}
	for name, c := range map[string]struct {
		denied        *store.Denied
		during        string
		calls         int
		kind, message string
	}{
		"while the model asks for a tool":         {left, "model", 0, "PermissionDenied", "not a member"},
		"while a tool runs":                       {left, "tool", 1, "PermissionDenied", "not a member"},
		"deleted while the model asks for a tool": {deleted, "model", 0, "ConversationParentMissing", gone},
		"deleted while a tool runs":               {deleted, "tool", 1, "ConversationParentMissing", gone},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
				if c.during == "model" {
					w.deny(c.denied)
				}
				return says("", `write {}`)(ctx, r)
			}, says("never")}
			w.tools["write"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				if c.during == "tool" {
					w.deny(c.denied)
				}
				return gives("written")(ctx, r, receive)
			}
			w.start(w.request())
			w.engine()
			w.finished("error", "error")
			w.equal(len(w.requests), 1)
			w.equal(len(w.calls), c.calls)
			w.is(fmt.Sprintf(`[%q, %q]`, c.kind, c.message), `SELECT jsonb_build_array(error ->> 'type', error ->> 'message') FROM agent_operations WHERE id = 'op'`)
			// Only the log says what is gone, since the error always names the message.
			if logged := strings.Contains(w.lines.text.String(), `"reason":"deleted"`); logged != c.denied.Gone {
				t.Errorf("the reason is logged: %v", logged)
			}
		})
	}
}

// Every other loss of rights is an error, and is noticed before the next request too.
func TestRightsAreReadBeforeEveryRequest(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `read {}`), says("never")}
	w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		w.deny(&store.Denied{Reason: "not a member"})
		return gives("x")(ctx, r, receive)
	}
	w.start(w.request())
	w.engine()
	w.finished("error", "error")
	w.equal(len(w.requests), 1)
}

// A long reply is cut, and what was written stays.
func TestAClosedShareCutsALongReply(t *testing.T) {
	w := newWorld(t)
	w.recheck = 20 * time.Millisecond
	w.replies = []reply{func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
		w.deny(&store.Denied{Reason: "The agent is no longer shared", Quiet: true})
		<-ctx.Done()
		return &modelruntime.Completion{Content: "half an ans"}, ctx.Err()
	}}
	w.start(w.request())
	w.engine()
	w.finished("interrupted", "interrupted")
	w.is(`{"c":"half an ans","i":true}`, `SELECT jsonb_build_object('c', content, 'i', metadata -> 'interruptedMidStream') FROM messages WHERE id = 'a1'`)
}

var closedAccount = &store.Denied{Reason: "The account of the owner is not active", Quiet: true}

func (w *world) closeAccount() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.owner = closedAccount
}

func (w *world) reads(want int) {
	w.t.Helper()
	w.mu.Lock()
	defer w.mu.Unlock()
	w.equal(w.ownerReads, want)
}

// stopsQuietly checks the end of a turn that is no error.
func (w *world) stopsQuietly() {
	w.t.Helper()
	if f := w.finished("interrupted", "interrupted"); f.GetErrorJson() != "" {
		w.t.Errorf("the end reports %s", f.GetErrorJson())
	}
	w.is(`null`, `SELECT error FROM agent_operations WHERE id = 'op'`)
}

func TestAClosedAccountStopsATurnThatBegins(t *testing.T) {
	w := newWorld(t)
	w.owner = closedAccount
	w.replies = []reply{says("never")}
	w.start(w.request())
	w.engine()
	w.stopsQuietly()
	w.equal(len(w.requests), 0)
	w.reads(1)
}

// The account is read by each worker that takes the turn, not before each step. So
// one that is closed meanwhile stops the turn when it goes on after a wait.
func TestAClosedAccountStopsATurnThatWaited(t *testing.T) {
	for name, c := range map[string]struct {
		call   string
		goesOn func(w *world)
	}{
		"for an approval": {`remove {}`, func(w *world) { w.approve("approve") }},
		"for a sub-agent": {`write {}`, func(w *world) {
			w.signal("r", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{DispatchId: "a1/0", Content: "child says", Success: true}}})
		}},
	} {
		for _, closed := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s, closed %v", name, closed), func(t *testing.T) {
				w := newWorld(t)
				w.replies = []reply{says("", c.call), says("done")}
				w.tools["remove"] = gives("removed")
				w.tools["write"] = func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
					return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: &agentruntimev1.Deferred{Reason: "child", ChildTurnId: "op2", RequestJson: `{"state":{}}`}}})
				}
				w.start(w.request())
				w.engine()
				event(w, (*agentruntimev1.TurnEvent).GetParked)
				w.reads(1)
				if closed {
					w.closeAccount()
				}
				c.goesOn(w)
				if !closed {
					w.finished("done", "done")
				} else {
					w.stopsQuietly()
					w.equal(len(w.requests), 1)
					w.equal(w.ran("remove"), 0)
				}
				w.reads(2)
			})
		}
	}
}

func TestAClosedAccountStopsATurnThatAnotherWorkerTakesOver(t *testing.T) {
	w := newWorld(t)
	reached := make(chan struct{})
	w.replies = []reply{says("", `read {}`), func(ctx context.Context, _ *Request) (*modelruntime.Completion, error) {
		close(reached)
		<-ctx.Done()
		return nil, ctx.Err()
	}, says("never")}
	w.tools["read"] = gives("found")
	w.start(w.request())
	_, kill := w.engine()
	<-reached
	kill()
	w.closeAccount()
	w.engine()
	w.stopsQuietly()
	w.equal(len(w.requests), 2)
	w.is(`"found"`, `SELECT content FROM messages WHERE role = 'tool'`)
	w.reads(2)
}

// One worker goes on with a turn that it has, while a share is read at each step.
func TestAWorkerReadsTheAccountOnce(t *testing.T) {
	w := newWorld(t)
	w.recheck = 20 * time.Millisecond
	rights := 0
	w.allowing = func() { rights++ }
	w.replies = []reply{
		func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
			w.closeAccount()
			time.Sleep(200 * time.Millisecond)
			return says("", `read {}`)(ctx, r)
		},
		says("", `read {}`, `write {}`), says("done"),
	}
	w.tools["read"], w.tools["write"] = gives("found"), gives("written")
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.requests), 3)
	w.reads(1)
	if rights < 6 {
		t.Errorf("the rights to the turn were read %d times", rights)
	}
}
