package engine

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
)

var (
	unheard  = connect.NewError(connect.CodeUnavailable, errors.New("away"))
	accepted = &agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Accepted{Accepted: &agentruntimev1.Accepted{}}}
)

func succeeds(text string) *agentruntimev1.ExecuteToolEvent {
	return &agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{Content: text, Success: true}}}
}

// A server can be away for longer than a call that runs would be waited for.
// What did not start there is not lost, and gets its whole time.
func TestACallThatDidNotStartIsNotGivenUp(t *testing.T) {
	w := newWorld(t)
	w.outage = 300 * time.Millisecond
	w.replies = []reply{says("", `write {}`), says("done")}
	began := time.Now()
	w.tools["write"] = func(_ context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		if time.Since(began) < 2*time.Second {
			return unheard
		}
		if left := time.Until(time.UnixMilli(r.GetDeadlineMs())); left < defaultToolTime-5*time.Second {
			t.Errorf("only %v are left for the tool", left)
		}
		return receive(succeeds("written"))
	}
	w.engine()
	w.start(w.request())
	w.finished("done", "done")
	w.is(`"written"`, `SELECT content FROM messages WHERE role = 'tool'`)
}

// A call that started is waited for as long as the host answers now and then.
func TestAStartedCallOutlivesShortOutages(t *testing.T) {
	w := newWorld(t)
	w.outage = 2 * time.Second
	w.replies = []reply{says("", `write {}`), says("done")}
	asked := 0
	w.tools["write"] = func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		if asked++; asked > 14 {
			return receive(succeeds("written"))
		}
		if asked%2 == 1 {
			_ = receive(accepted)
		}
		return unheard
	}
	w.engine()
	w.start(w.request())
	w.finished("done", "done")
	w.is(`"written"`, `SELECT content FROM messages WHERE role = 'tool'`)
}

// The process that ran the call is gone. What may run again does, at once. For
// anything else the model hears that nobody knows how it ended.
func TestTheProcessOfACallIsGone(t *testing.T) {
	gone := func(first bool) tool {
		return func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
			if !first {
				return receive(succeeds("text"))
			}
			first = false
			_ = receive(accepted)
			return connect.NewError(connect.CodeAborted, errors.New("the process that ran the tool is gone"))
		}
	}
	for name, want := range map[string]struct {
		text     string
		attempts int
	}{
		"read":  {"text", 2},
		"write": {UnknownOutcome, 1},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{says("", name+` {}`), says("done")}
			w.tools[name] = gone(true)
			w.engine()
			w.start(w.request())
			w.finished("done", "done")
			w.equal(strings.Trim(w.read(`SELECT content FROM messages WHERE role = 'tool'`), `"`), want.text)
			w.equal(len(w.calls), want.attempts)
		})
	}
}

// The previous engine began to count anew when it ran a step again. A process that
// is lost takes none of the tries of a tool that is busy.
func TestALostCallIsNoTryOfTheTool(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `read {}`), says("done")}
	var tries []string
	w.tools["read"] = func(_ context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		step := obj(obj(must(js.Parse(r.GetRuntimeJson()))).Get("step"))
		tries = append(tries, fmt.Sprint(step.Get("attempt"), "-", js.Coalesce(step.Get("lost"), 0)))
		_ = receive(accepted)
		switch len(tries) {
		case 1, 3:
			return connect.NewError(connect.CodeAborted, errors.New("the process that ran the tool is gone"))
		case 2, 4:
			return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{ErrorJson: `{"kind":"retry","message":"busy"}`}}})
		}
		return receive(succeeds("text"))
	}
	w.engine()
	w.start(w.request())
	w.finished("done", "done")
	w.is(`"text"`, `SELECT content FROM messages WHERE role = 'tool'`)
	w.equal(strings.Join(tries, " "), "1-0 2-1 3-1 4-2 5-2")
}

// A worker takes over a call that was sent and whose time is over by then.
// Nobody knows whether it started, so the host is asked.
func TestAnotherWorkerAsksForACallThatIsOverdue(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `write {"timeout":1500}`), says("done")}
	reached := make(chan struct{}, 8)
	alive := false
	w.tools["write"] = func(ctx context.Context, _ *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		w.mu.Lock()
		now := alive
		w.mu.Unlock()
		if !now {
			reached <- struct{}{}
			return unheard
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		return receive(succeeds("written"))
	}
	_, kill := w.engine()
	w.start(w.request())
	<-reached
	kill()
	// Longer than the call may take and may report late.
	time.Sleep(1500*time.Millisecond + replyTime + time.Second)
	w.mu.Lock()
	alive = true
	w.mu.Unlock()
	w.engine()
	w.finished("done", "done")
	w.is(`"written"`, `SELECT content FROM messages WHERE role = 'tool'`)
}
