package replay

import (
	"context"
	"crypto/rand"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/protobuf/encoding/protojson"

	"github.com/lobehub/lobehub/go/agent/durable"
	"github.com/lobehub/lobehub/go/agent/js"
	"github.com/lobehub/lobehub/go/agent/ledger"
	"github.com/lobehub/lobehub/go/agent/testredis"
	loopv1 "github.com/lobehub/lobehub/go/gen/lobehub/loop/v1"
	"github.com/lobehub/lobehub/go/loop/engine"
	"github.com/lobehub/lobehub/go/loop/provider"
	"github.com/lobehub/lobehub/go/loop/rules"
	"github.com/lobehub/lobehub/go/loop/service"
	"github.com/lobehub/lobehub/go/loop/store"
)

// online is a world that runs a turn on a real ledger, as a service does, and
// writes down what a recording needs.
type online struct {
	memory
	t       *testing.T
	service *service.Service

	mu       sync.Mutex
	clock    time.Time
	replies  []string
	answers  []string
	payloads []string
	// iterations are what was recorded; steps of the engine are counted from 1.
	iterations []*js.Object
	wrote      chan struct{}
	done       chan *loopv1.Finished
	snapshots  map[string]*js.Object
}

func (o *online) OpenAnswer(_ context.Context, _ store.Turn, a store.NewAnswer) error {
	o.answered(a)
	return nil
}

func (o *online) FinishTool(ctx context.Context, t store.Turn, r store.ToolOutcome, p store.Progress, next *store.NewAnswer) error {
	if next != nil {
		o.answered(*next)
	}
	return o.memory.FinishTool(ctx, t, r, p, next)
}

func (o *online) answered(a store.NewAnswer) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.answers = append(o.answers, a.ID)
}

func (o *online) add(at *js.Object, key string, value any) {
	list, _ := js.AsArray(at.Get(key))
	at.Set(key, append(list, value))
}

func (o *online) Call(_ context.Context, r *engine.Request, _ func(provider.Event) error) (*provider.Completion, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.payloads = append(o.payloads, string(js.Stringify(r.Payload))+string(js.Stringify(r.Activations)))
	last := len(o.iterations) - 1
	// Signals open an iteration before its request comes, a retry stays in one.
	if last < 0 || o.iterations[last].Has("step") && o.iterations[last].Get("step") != float64(r.Step) {
		o.iterations = append(o.iterations, js.Obj())
		last++
	}
	now, reply := o.iterations[last], parse(o.replies[0])
	o.replies = o.replies[1:]
	now.Set("step", float64(r.Step)).Set("at", float64(o.clock.UnixMilli())).Set("assistantMessageId", o.answers[len(o.answers)-1])
	o.add(now, "calls", reply)
	o.clock = o.clock.Add(time.Minute)
	c, err := reader{}.call(reply, "reply")
	if err != nil {
		o.t.Error(err)
	}
	if c.failure != nil {
		return nil, c.failure
	}
	return c.completion, nil
}

func (o *online) RelayModelCall(context.Context, *loopv1.RelayModelCallRequest, func(*loopv1.RelayModelCallEvent) error) error {
	return errors.New("no devices here")
}

func (o *online) ExecuteTool(_ context.Context, r *loopv1.ExecuteToolRequest, receive func(*loopv1.ExecuteToolEvent) error) error {
	if r.GetInternal() {
		return receive(&loopv1.ExecuteToolEvent{Kind: &loopv1.ExecuteToolEvent_Result{Result: &loopv1.ToolResult{Success: true, StateJson: `{"revoked":[]}`}}})
	}
	switch r.GetApiName() {
	case "read":
		// The call that was made last ends first, and somebody writes meanwhile.
		<-o.wrote
		o.signal(steer("s1", "and hurry"))
	case "write":
		defer close(o.wrote)
	}
	content, state := "did "+r.GetApiName(), `{"n":1}`
	o.mu.Lock()
	for _, one := range o.iterations {
		if one.Get("assistantMessageId") == r.GetAssistantMessageId() {
			o.add(one, "toolResults", js.Obj("toolCallId", r.GetToolCallId(), "messageId", r.GetToolMessageId(), "content", content, "pluginState", parse(state), "error", nil, "success", true))
		}
	}
	o.mu.Unlock()
	return receive(&loopv1.ExecuteToolEvent{Kind: &loopv1.ExecuteToolEvent_Result{Result: &loopv1.ToolResult{Content: content, StateJson: state, Success: true}}})
}

func (o *online) signal(text string) {
	o.mu.Lock()
	last := o.iterations[len(o.iterations)-1]
	if last.Has("calls") {
		last = js.Obj()
		o.iterations = append(o.iterations, last)
	}
	o.add(last, "before", parse(text))
	o.mu.Unlock()
	m := &loopv1.SignalRequest{}
	if err := protojson.Unmarshal([]byte(text), m); err != nil {
		o.t.Error(err)
	}
	m.TurnId, m.SignalId = "op_1", rand.Text()
	reply, err := o.service.Signal(context.Background(), m)
	if err != nil || reply.GetStatus() != loopv1.SignalStatus_SIGNAL_STATUS_ACCEPTED {
		o.t.Errorf("%v %v", reply, err)
	}
}

func (o *online) OnTurnEvent(_ context.Context, event *loopv1.TurnEvent) error {
	if asked := event.GetApprovalRequested(); asked != nil {
		o.signal(decision("approve", asked.GetToolMessageIds()[0]))
	}
	if f := event.GetFinished(); f != nil {
		o.done <- f
	}
	return nil
}

func (o *online) Allowed(context.Context, *loopv1.StartRequest) (string, error) { return "", nil }

func (o *online) Load(_ context.Context, _ string, ids []string) (map[string]*js.Object, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	out := map[string]*js.Object{}
	for _, id := range ids {
		if one := o.snapshots[id]; one != nil {
			out[id] = one
		}
	}
	return out, nil
}

func (o *online) Commit(_ context.Context, _, id string, snapshot *js.Object) (*js.Object, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.snapshots[id] = snapshot
	return snapshot, nil
}

func (o *online) Replace(context.Context, string, string, *js.Object) error { return nil }

func TestAReplayMakesTheRequestsOfTheRecordedTurn(t *testing.T) {
	o := &online{
		t: t, clock: time.UnixMilli(1767323045000), wrote: make(chan struct{}),
		done: make(chan *loopv1.Finished, 1), snapshots: map[string]*js.Object{},
		replies: []string{busy, says("two at once", read, `write c2 {"path":"b"}`), says("may I?", `remove c3 {}`), says("done")},
	}
	o.answers = []string{"a1"}
	deployment := "replay-" + strings.ToLower(rand.Text())
	db, err := durable.Open(testredis.URL(t), deployment, 8)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for i := range durable.Partitions {
			if keys, _ := db.Keys(context.Background(), durable.Prefix(deployment, i)+"*").Result(); len(keys) > 0 {
				db.Del(context.Background(), keys...)
			}
		}
		_ = db.Close()
	})
	turns := ledger.New(db, ledger.Config{Deployment: deployment, Worker: "w"})
	o.service = service.New(service.Config{Ledger: turns})
	e := engine.New(turns, engine.Config{
		Slots: 1, Store: o, Host: o, Device: o, Models: o, Access: o, Snapshots: o, Names: rules.ToolNames{MaxLength: 64},
		Now: func() time.Time { o.mu.Lock(); defer o.mu.Unlock(); return o.clock },
	})
	request := &loopv1.StartRequest{}
	if err := decode(parse(start), request, "start"); err != nil {
		t.Fatal(err)
	}
	request.TurnId = "op_1"
	if _, err := o.service.Start(t.Context(), request); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	over := make(chan struct{})
	go func() { e.Run(ctx); close(over) }()
	defer func() { cancel(); <-over }()
	select {
	case f := <-o.done:
		if f.GetStatus() != "done" {
			t.Fatal(f)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("the turn did not end")
	}

	input := recording()
	for _, one := range o.iterations {
		one.Set("step", one.Get("step").(float64)-1)
		o.add(input, "iterations", one)
	}
	var payloads strings.Builder
	out := play(t, Config{Payloads: &payloads}, input)[0]
	if out.turn.Get("status") != Replayed || texts(out.turn.Get("warnings")) != "" {
		t.Fatalf("%s\n%s", js.Stringify(out.turn), js.Stringify(input))
	}
	var again []string
	for line := range strings.Lines(payloads.String()) {
		one := parse(line)
		again = append(again, string(js.Stringify(one.Get("payload")))+string(js.Stringify(js.Coalesce(at(one, "options").Get("toolActivationContext"), nil))))
	}
	if len(o.payloads) != 4 || !slices.Equal(again, o.payloads) {
		t.Fatalf("%d and %d requests\n%s\n\n%s", len(again), len(o.payloads), strings.Join(again, "\n"), strings.Join(o.payloads, "\n"))
	}
	if text := told(out.requests[3]); !strings.HasSuffix(text, "tool: did read\ntool: did write\nuser: and hurry\nassistant: may I? +c3\ntool: did remove") {
		t.Fatal(text)
	}
}
