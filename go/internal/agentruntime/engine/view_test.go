package engine

import (
	"errors"
	"slices"
	"strings"
	"testing"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// Those who watch read the messages again when they hear of a result, a step
// or the end. By then the database has them.
func TestWhatPeopleSee(t *testing.T) {
	w := newWorld(t)
	w.tools["read"] = gives("content")
	w.replies = []reply{says("let me see", `read {"path":"a"}`, `remove {"path":"b"}`), says("done")}
	var stored []string
	w.look = func(u Update) {
		switch data := u.Data.(type) {
		case object:
			switch {
			case u.Kind == "tool_end":
				id := str(obj(obj(data.Get("payload")).Get("toolCalling")).Get("id"))
				stored = append(stored, id+" "+w.read(`SELECT m.content FROM messages m JOIN message_plugins p ON p.id = m.id WHERE p.tool_call_id = $1`, id))
			case data.Get("phase") == "execution_complete":
				stored = append(stored, w.read(`SELECT status FROM agent_operations WHERE id = 'op'`))
			case data.Get("chunkType") == "tools_calling":
				stored = append(stored, w.read(`SELECT count(*) FROM message_plugins WHERE intervention ->> 'status' = 'pending'`))
			}
		}
	}
	w.start(w.request())
	w.engine()
	asked := event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested)
	w.until("a parked turn", func() bool { return len(w.shown) > 0 && w.shown[len(w.shown)-1].Kind == "left" })
	w.equal(w.kinds(), "claimed step_start stream_start stream_end step_complete step_start tool_start tool_end step_start stream_chunk parked left")
	w.tools["remove"] = gives("removed")
	w.signal("s1", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{ToolMessageId: asked.GetToolMessageIds()[0], Kind: "approve", ResolutionId: "r1"}}})
	w.finished("done", "done")
	w.until("the end", func() bool { return len(w.settled) > 0 && w.shown[len(w.shown)-1].Kind == "left" })
	w.equal(w.kinds(), "claimed step_start stream_start stream_end step_complete step_start tool_start tool_end step_start stream_chunk parked left "+
		"claimed resumed step_start tool_start tool_end step_complete step_start stream_start stream_end visible_output_end step_complete step_complete ended left")
	w.equal(strings.Join(stored, ", "), `call_read_0 "content", 1, call_remove_1 "removed", "done"`)
	first, last := w.shown[0], w.shown[len(w.shown)-2]
	if c := first.Data.(*Claimed); c.Epoch != 1 || c.Start.GetTurnId() != "op" {
		t.Fatalf("claimed %+v", c)
	}
	if e := last.Data.(*agentruntimev1.TurnEvent); e.GetFinished().GetStatus() != "done" || e.GetEventId() != w.settled[0].GetEventId() || e.GetEpoch() != 2 {
		t.Fatalf("ended %v, settled %v", e, w.settled)
	}
}

// The end is offered until the gateway has it, and the host hears of it again.
func TestEndIsSettled(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("hello")}
	w.unsettled = errors.New("away")
	w.start(w.request())
	w.engine()
	w.until("a second try", func() bool {
		if len(w.settled) >= 2 {
			w.unsettled = nil
		}
		return len(w.settled) >= 3
	})
}

// The pieces of a reply name the calls as people know them, all of them each
// time.
func TestCallsWhileTheyArrive(t *testing.T) {
	w := newWorld(t)
	w.tools["read"] = gives("content")
	w.pieces = []modelruntime.Event{
		{Type: "text", Data: "so"},
		{Type: "tool_calls", Data: []any{js.Obj("index", 0.0, "id", "c", "type", "function", "function", js.Obj("name", "files____read____builtin", "arguments", `{"pa`))}},
		{Type: "tool_calls", Data: []any{js.Obj("index", 0.0, "function", js.Obj("arguments", `th":1}`))}},
	}
	w.replies = []reply{says("so", `read {"path":1}`), says("done")}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	var got []string
	for _, u := range w.shown {
		if e, ok := u.Data.(modelruntime.Event); ok && e.Type == "tool_calls" && len(got) < 2 {
			call := obj(list(e.Data)[0])
			got = append(got, str(call.Get("identifier"))+"."+str(call.Get("apiName"))+" "+str(call.Get("arguments")))
			if u.Call == "" || u.Answer != "a1" {
				t.Fatalf("%+v", u)
			}
		}
	}
	w.equal(strings.Join(got, ", "), `files.read {"pa, files.read {"path":1}`)
}

func (w *world) kinds() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	var out []string
	for _, u := range w.shown {
		out = append(out, u.Kind)
	}
	return strings.Join(out, " ")
}

// A worker that takes the turn over shows the calls that wait for a browser as
// the one before did.
func TestOpenCallsAfterATakeover(t *testing.T) {
	w := newWorld(t)
	w.replies = []reply{says("", `read {}`), says("done")}
	r := w.request()
	r.Toolset.Tools[0].Executor = "client"
	w.start(r)
	_, kill := w.engine()
	last := func(kind string) *Update {
		for _, u := range slices.Backward(w.shown) {
			if u.Kind == kind {
				return &u
			}
		}
		return nil
	}
	w.until("an open call", func() bool { return last("tool_execute") != nil })
	kill()
	w.engine()
	w.until("a takeover", func() bool { return last("claimed").Data.(*Claimed).Epoch == 2 })
	open := last("claimed").Data.(*Claimed).Open
	w.equal(len(open), 1)
	want := obj(last("tool_execute").Data).With("kind", "tool_execute")
	w.equal(open[0].Len(), want.Len())
	for key, value := range want.All() {
		w.equal(string(js.Stringify(open[0].Get(key))), string(js.Stringify(value)))
	}
	saved, err := w.ledger("").Inspect(t.Context(), "op", StatePart)
	w.ok(err)
	view, _, err := Describe(saved.Parts[StatePart])
	w.ok(err)
	w.equal(string(js.Stringify(view.Get("openCalls"))), string(js.Stringify([]any{open[0]})))
	w.childSays(`{}`)
	w.finished("done", "done")
}
