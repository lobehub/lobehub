// Package stream shows running turns to the people who watch them. The engine
// says what happens, a goroutine for each turn passes it on to the gateway, and
// a window that joins late or missed something reads the current state. None of
// it is needed to run a turn: the gateway may be away.
package stream

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync"
	"time"

	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentgateway"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/redact"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// Conn is one channel to the gateway. *gateway.Publisher is the real one.
type Conn interface {
	Send(ctx context.Context, patience time.Duration, events []agentgateway.Event, taken func() bool) error
	End(ctx context.Context, id string, event json.RawMessage) error
	Close() error
}

type Config struct {
	// Open connects to the gateway. nil shows nothing live.
	Open func(ctx context.Context, init agentgateway.Init) (Conn, error)
	// Route is the gateway's route at this moment. It goes with Open.
	Route func(ctx context.Context) (*agentruntimev1.GatewayRoute, error)
	Log   *slog.Logger
	// Pause is how long text is collected before it is sent.
	Pause time.Duration
}

// Hub holds the turns that run here, and those whose last events are on their
// way.
type Hub struct {
	Config
	mu    sync.Mutex
	turns map[string]*live
	ended map[string]time.Time
	work  sync.WaitGroup
}

func New(c Config) *Hub {
	if c.Log == nil {
		c.Log = slog.Default()
	}
	if c.Pause == 0 {
		c.Pause = 40 * time.Millisecond
	}
	return &Hub{Config: c, turns: map[string]*live{}, ended: map[string]time.Time{}}
}

// live is a turn that runs here.
type live struct {
	id      string
	epoch   uint64
	start   *agentruntimev1.StartRequest
	visitor bool

	mu    sync.Mutex
	state state
	// viewSeq and publicSeq number the changes for the owner and for others.
	viewSeq, publicSeq uint64
	calls              []*agentruntimev1.LlmCallTiming

	out *sender
	// over is closed when nothing more is sent, told whether the end arrived.
	over chan struct{}
	told bool
}

// state is what a window needs that joins now.
type state struct {
	status, answer, call string
	// reason is what the turn waits for.
	reason          any
	text, reasoning []byte
	tools           []any
	model, provider any
	step            int
	// open are the calls a browser may run or answer.
	open []*js.Object
	// wait says that the model keeps people waiting, or is nil.
	wait *js.Object
}

// Show takes what the engine says. It never waits.
func (h *Hub) Show(turn string, u engine.Update) {
	if begun, ok := u.Data.(*engine.Claimed); ok {
		h.begin(turn, begun)
		return
	}
	h.mu.Lock()
	l := h.turns[turn]
	h.mu.Unlock()
	if l == nil {
		return
	}
	if u.Kind == "left" {
		l.out.close()
		return
	}
	l.show(u)
}

func (h *Hub) begin(turn string, c *engine.Claimed) {
	l := &live{id: turn, epoch: c.Epoch, start: c.Start, visitor: c.Start.GetScope().GetVisitor() != nil, over: make(chan struct{})}
	l.state.status, l.state.answer, l.state.open = "running", c.Start.GetAssistantMessageId(), c.Open
	l.out = newSender(h, l)
	h.mu.Lock()
	before := h.turns[turn]
	h.turns[turn] = l
	h.mu.Unlock()
	if before != nil {
		// This worker has the turn again before it let go of it.
		before.out.close()
	}
	h.work.Go(func() {
		defer close(l.over)
		l.told = l.out.run()
		h.mu.Lock()
		defer h.mu.Unlock()
		if h.turns[turn] == l {
			delete(h.turns, turn)
		}
		if l.told {
			h.ended[turn] = time.Now()
			for id, at := range h.ended {
				if time.Since(at) > retry {
					delete(h.ended, id)
				}
			}
		}
	})
	l.mu.Lock()
	defer l.mu.Unlock()
	l.status("running")
}

// Close waits until what was shown is sent, or ctx ends.
func (h *Hub) Close(ctx context.Context) {
	done := make(chan struct{})
	go func() { h.work.Wait(); close(done) }()
	select {
	case <-done:
	case <-ctx.Done():
	}
}

func (l *live) show(u engine.Update) {
	l.mu.Lock()
	defer l.mu.Unlock()
	s := &l.state
	s.step = u.Step
	if u.Answer != "" {
		s.answer = u.Answer
	}
	switch data := u.Data.(type) {
	case modelruntime.Event:
		l.chunk(u, data)
		return
	case *agentruntimev1.TurnEvent:
		l.finish(data)
		return
	}
	data := js.AsObject(u.Data)
	if data == nil {
		data = js.Obj()
	}
	switch u.Kind {
	case "stream_start":
		s.call, s.text, s.reasoning, s.tools, s.wait = u.Call, nil, nil, nil, nil
		s.model, s.provider = data.Get("model"), data.Get("provider")
		l.calls = append(l.calls, &agentruntimev1.LlmCallTiming{LlmCallId: u.Call, IterationNo: uint32(u.Step), State: "sent", StartedAtMs: time.Now().UnixMilli()})
		data = data.With("llmCallId", u.Call)
	case "stream_retry":
		l.settleCall("failed")
		s.text, s.reasoning, s.tools = nil, nil, nil
	case "stream_end":
		l.settleCall("completed")
		if text, ok := data.Get("finalContent").(string); ok {
			s.text = []byte(text)
		}
		data = data.With("llmCallId", u.Call, "messageId", u.Answer)
	case "error", "interrupted":
		// The end says it, once the answer is stored.
		l.settleCall("failed")
		return
	case "parked":
		s.reason = data.Get("status")
		l.status("waiting")
		return
	case "resumed":
		s.open, s.reason = nil, nil
		l.status("running")
		return
	case "tool_execute", "tool_input_required":
		s.open = append(s.open, data.With("kind", u.Kind))
		l.status(s.status)
		return
	case "tool_end":
		l.closeCall(data)
	case "step_complete":
		if wait := js.AsObject(data.Get("modelWait")); wait != nil {
			if s.wait = wait; wait.Get("state") == "resumed" || wait.Get("state") == "ended" {
				s.wait = nil
			}
		}
	case "compression_start", "compression_complete":
		// The stored messages changed.
		l.status(s.status)
		return
	}
	l.send(u, data)
}

// settleCall notes how the model request in flight went.
func (l *live) settleCall(state string) {
	if n := len(l.calls); n > 0 && l.calls[n-1].State == "sent" {
		l.calls[n-1].State, l.calls[n-1].FinishedAtMs = state, time.Now().UnixMilli()
	}
}

func (l *live) closeCall(data *js.Object) {
	id := js.AsObject(js.AsObject(data.Get("payload")).Get("toolCalling")).Get("id")
	open := l.state.open[:0:0]
	for _, call := range l.state.open {
		if call.Get("toolCallId") != id && js.AsObject(call.Get("call")).Get("id") != id {
			open = append(open, call)
		}
	}
	l.state.open = open
}

// chunk shows a piece of a reply.
func (l *live) chunk(u engine.Update, event modelruntime.Event) {
	s := &l.state
	if n := len(l.calls); n > 0 && l.calls[n-1].FirstTokenAtMs == 0 {
		switch event.Type {
		case "text", "reasoning", "content_part", "reasoning_part", "tool_calls":
			l.calls[n-1].FirstTokenAtMs = time.Now().UnixMilli()
		}
	}
	text, _ := event.Data.(string)
	switch event.Type {
	case "content_part", "reasoning_part":
		// An image is shown once it is stored.
		part := js.AsObject(event.Data)
		if part.Get("partType") == "image" {
			return
		}
		text = js.AsString(part.Get("content"))
	}
	switch event.Type {
	case "text", "content_part":
		for text != "" {
			n := split(text, mostText)
			l.out.push(&item{kind: textItem, call: u.Call, relay: u.Relay, answer: u.Answer, step: u.Step, offset: len(s.text), text: text[:n]})
			s.text, text = append(s.text, text[:n]...), text[n:]
		}
	case "reasoning", "reasoning_part":
		for text != "" {
			n := split(text, mostText)
			l.out.push(&item{kind: reasoningItem, call: u.Call, relay: u.Relay, answer: u.Answer, step: u.Step, text: text[:n]})
			s.reasoning, text = append(s.reasoning, text[:n]...), text[n:]
		}
	case "tool_calls":
		s.tools, _ = js.AsArray(event.Data)
		l.out.push(&item{kind: toolsItem, call: u.Call, relay: u.Relay, answer: u.Answer, step: u.Step, tools: s.tools})
	}
}

func (l *live) send(u engine.Update, data *js.Object) {
	l.out.push(&item{step: u.Step, name: u.Kind, data: data})
}

// status announces a change of the turn, or that its messages changed. The
// owner also learns which calls a browser may run, by ID: one that does not know
// a call asks for the view. The gateway needs the reason of a wait for clients
// that take a turn that waits for a person for finished.
func (l *live) status(status string) {
	l.state.status = status
	own := js.Obj("status", status, "turnId", l.id, "operationId", l.id, "generation", float64(l.start.GetScope().GetGeneration()),
		"assistantMessageId", l.state.answer)
	var open []any
	for _, call := range l.state.open {
		if call.Get("kind") == "tool_execute" {
			open = append(open, call.Get("dispatchId"))
		}
	}
	if open != nil {
		own.Set("openCalls", open)
	}
	public := js.Obj("status", status)
	if l.state.reason != nil {
		own.Set("reason", l.state.reason)
		public.Set("reason", l.state.reason)
	}
	l.note("turn.updated", l.id, own, public)
}

// note sends a numbered change to the owner and what others may know of it.
func (l *live) note(kind, entity string, own, public *js.Object) {
	scope := "workspace"
	if l.visitor {
		scope = "visitor"
	}
	if l.visitor || l.start.GetScope().GetWorkspaceId() != "" {
		l.publicSeq++
		l.numbered(scope, l.publicSeq, kind, l.id, public)
	}
	if !l.visitor {
		l.viewSeq++
		l.numbered("owner", l.viewSeq, kind, entity, own)
	}
}

func (l *live) numbered(scope string, seq uint64, kind, entity string, payload *js.Object) {
	id := eventID(l.epoch, "v-"+scope, seq)
	l.out.push(&item{id: id, name: "turn_view", data: js.Obj(
		"scope", scope, "turn", l.id, "generation", float64(l.start.GetScope().GetGeneration()), "epoch", float64(l.epoch), "viewSeq", float64(seq),
		"eventId", id, "baseRev", float64(l.start.GetScope().GetHistoryRev()), "entity", entity, "entityVersion", float64(seq), "kind", kind, "payload", payload,
	)})
}

// finish shows the stored end.
func (l *live) finish(event *agentruntimev1.TurnEvent) {
	done := event.GetFinished()
	l.settleCall("completed")
	l.state.status, l.state.open = done.GetStatus(), nil
	rev := float64(done.GetHistoryRev())
	topic := l.start.GetScope().GetTopicId()
	if topic == "" {
		topic = l.id
	}
	l.note("history.committed", topic, js.Obj("historyRev", rev, "pendingCount", float64(len(done.GetPendingToolMessageIds())), "turnId", l.id), js.Obj("historyRev", rev))
	l.note("result.available", l.id, js.Obj("operationId", l.id, "status", done.GetStatus()), js.Obj("status", done.GetStatus()))
	id, body := ending(event)
	l.out.push(&item{id: id, name: "agent_runtime_end", body: body})
}

// ending is the last event of a turn. It is the same whoever sends it.
func ending(event *agentruntimev1.TurnEvent) (id string, body json.RawMessage) {
	done := event.GetFinished()
	data := js.Obj("reason", done.GetStatus(), "historyRev", float64(done.GetHistoryRev()))
	if event.GetScope().GetVisitor() == nil {
		data.Set("pendingCount", float64(len(done.GetPendingToolMessageIds())))
		if done.GetErrorJson() != "" {
			if stored, err := js.Parse(done.GetErrorJson()); err == nil {
				data.Set("errorType", js.AsObject(stored).Get("type"))
			}
		}
	}
	return "end-" + eventID(event.GetEpoch(), "", 0), frame(event.GetTurnId(), 0, "agent_runtime_end", data, event.GetOccurredAtMs())
}

func frame(turn string, step int, name string, data any, at int64) json.RawMessage {
	return js.Stringify(js.Obj("type", name, "data", data, "operationId", turn, "stepIndex", float64(step), "timestamp", float64(at)))
}

// Read returns the current state of a turn that runs here, or nil.
func (h *Hub) Read(turn, visibility string, after uint64) *agentruntimev1.GetViewResponse {
	h.mu.Lock()
	l := h.turns[turn]
	h.mu.Unlock()
	if l == nil || l.out.gone() {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	s, scope := l.state, l.start.GetScope()
	seq := l.viewSeq
	if visibility != "owner" {
		seq = l.publicSeq
	}
	view := &agentruntimev1.GetViewResponse{Found: true, Epoch: l.epoch, ViewSeq: seq}
	if visibility == "owner" {
		// The view is written out after the lock is gone.
		for _, call := range l.calls {
			view.LlmCalls = append(view.LlmCalls, proto.CloneOf(call))
		}
	}
	if after > 0 && after == seq {
		return view
	}
	data := js.Obj("status", s.status, "messageId", s.answer, "llmCallId", s.call, "text", string(s.text), "reasoning", string(s.reasoning), "toolsCalling", append([]any{}, s.tools...),
		"model", s.model, "provider", s.provider, "stepIndex", float64(s.step), "generation", float64(scope.GetGeneration()), "historyRev", float64(scope.GetHistoryRev()))
	open := make([]any, len(s.open))
	for i, call := range s.open {
		open[i] = call
	}
	data.Set("openCalls", open)
	if s.wait != nil {
		since, _ := s.wait.Get("since").(float64)
		data.Set("modelWait", s.wait.With("elapsedMs", max(0, float64(time.Now().UnixMilli())-since)))
	}
	shown := any(data)
	if visibility != "owner" {
		shown = redact.Redact(data)
	}
	view.ViewJson = string(js.Stringify(shown))
	return view
}
