package stream

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/protobuf/proto"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentgateway"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// window is a gateway that can be away, lose answers and refuse events.
type window struct {
	mu     sync.Mutex
	inits  []agentgateway.Init
	ids    []string
	bodies map[string]json.RawMessage
	ends   int
	// away connections fail, lost answers do after the event is taken.
	away, lost int
	refuse     map[string]string
}

func (w *window) open(_ context.Context, init agentgateway.Init) (Conn, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.away > 0 {
		w.away--
		return nil, errors.New("away")
	}
	w.inits = append(w.inits, init)
	return &pipe{w}, nil
}

type pipe struct{ w *window }

func (p *pipe) Close() error { return nil }

func (p *pipe) End(ctx context.Context, id string, event json.RawMessage) error {
	p.w.mu.Lock()
	p.w.ends++
	p.w.mu.Unlock()
	return p.publish(ctx, id, event)
}

func (p *pipe) Send(ctx context.Context, _ time.Duration, events []agentgateway.Event, taken func() bool) error {
	for _, event := range events {
		put := p.publish
		if event.End {
			put = p.End
		}
		if err := put(ctx, event.ID, event.Body); err != nil {
			return err
		}
		if !taken() {
			break
		}
	}
	return nil
}

func (p *pipe) publish(_ context.Context, id string, event json.RawMessage) error {
	w := p.w
	w.mu.Lock()
	defer w.mu.Unlock()
	for text, code := range w.refuse {
		if strings.Contains(string(event), text) {
			return &agentgateway.Rejection{Frame: "publish", Code: code}
		}
	}
	if old, ok := w.bodies[id]; ok && !bytes.Equal(old, event) {
		return &agentgateway.Rejection{Frame: "publish", Code: "event_conflict"}
	} else if !ok {
		w.bodies[id] = bytes.Clone(event)
		w.ids = append(w.ids, id)
	}
	if w.lost > 0 {
		w.lost--
		return errors.New("lost")
	}
	return nil
}

// lines are the events as "type" or "type field", without the numbered views.
func (w *window) lines(views bool) (out []string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for _, id := range w.ids {
		parsed, _ := js.Parse(string(w.bodies[id]))
		event := js.AsObject(parsed)
		data := js.AsObject(event.Get("data"))
		line := js.AsString(event.Get("type"))
		switch line {
		case "turn_view":
			if !views {
				continue
			}
			line = fmt.Sprint(data.Get("scope"), " ", data.Get("viewSeq"), " ", data.Get("kind"), " ", string(js.Stringify(data.Get("payload"))))
		case "stream_chunk":
			line = strings.TrimSpace(fmt.Sprint(js.AsString(data.Get("chunkType")), " ", js.AsString(data.Get("content")), js.AsString(data.Get("reasoning"))))
			if at := data.Get("textOffset"); at != nil && at != js.Undefined {
				line += fmt.Sprint("@", at)
			}
		case "agent_runtime_end":
			line += " " + string(js.Stringify(data))
		}
		out = append(out, line)
	}
	return out
}

func newWindow() *window {
	return &window{bodies: map[string]json.RawMessage{}, refuse: map[string]string{}}
}

func route(context.Context) (*agentruntimev1.GatewayRoute, error) {
	return &agentruntimev1.GatewayRoute{AgentAuthority: "go", AgentRouteVersion: 1}, nil
}

func scope() *agentruntimev1.TurnScope {
	return &agentruntimev1.TurnScope{UserId: "u", AgentId: "agt", TopicId: "tpc", Generation: 3, HistoryRev: 4}
}

func claimed(s *agentruntimev1.TurnScope) engine.Update {
	return engine.Update{Kind: "claimed", Data: &engine.Claimed{Epoch: 2, Start: &agentruntimev1.StartRequest{
		TurnId: "op", AssistantMessageId: "a1", Scope: s, Gateway: &agentruntimev1.GatewayRoute{AgentAuthority: "go", AgentRouteVersion: 1}}}}
}

func ended(s *agentruntimev1.TurnScope) *agentruntimev1.TurnEvent {
	return &agentruntimev1.TurnEvent{EventId: "finished", TurnId: "op", Epoch: 2, Scope: s, OccurredAtMs: time.Now().UnixMilli(),
		Kind: &agentruntimev1.TurnEvent_Finished{Finished: &agentruntimev1.Finished{Status: "done", Reason: "done", HistoryRev: 5}}}
}

func piece(kind string, data any) engine.Update {
	return engine.Update{Kind: "stream_chunk", Answer: "a1", Call: "c1", Data: modelruntime.Event{Type: kind, Data: data}}
}

func play(h *Hub, s *agentruntimev1.TurnScope, end *agentruntimev1.TurnEvent) {
	h.Show("op", claimed(s))
	h.Show("op", engine.Update{Kind: "stream_start", Answer: "a1", Call: "c1", Data: js.Obj("assistantMessage", js.Obj("id", "a1", "model", "m"), "model", "m", "provider", "p")})
	for _, text := range []string{"hé", "l", "lo"} {
		h.Show("op", piece("text", text))
	}
	h.Show("op", piece("reasoning", "hm"))
	h.Show("op", piece("text", "!"))
	h.Show("op", engine.Update{Kind: "stream_end", Answer: "a1", Call: "c1", Data: js.Obj("finalContent", "héllo!", "usage", js.Obj("cost", 1.0))})
	h.Show("op", engine.Update{Kind: "ended", Data: end})
	h.Show("op", engine.Update{Kind: "left"})
}

func same(t *testing.T, got []string, want ...string) {
	t.Helper()
	if g, w := strings.Join(got, "\n"), strings.Join(want, "\n"); g != w {
		t.Fatalf("got\n%s\nwant\n%s", g, w)
	}
}

const ending0 = `agent_runtime_end {"reason":"done","historyRev":5,"pendingCount":0}`

// A client that shows the output of its own model finds that call here.
func TestTextFromADeviceNamesItsCall(t *testing.T) {
	t.Parallel()
	w := newWindow()
	h := New(Config{Open: w.open, Route: route, Pause: time.Millisecond})
	h.Show("op", claimed(scope()))
	for _, one := range []engine.Update{piece("text", "a"), piece("reasoning", "b"), piece("tool_calls", []any{js.Obj("id", "c")})} {
		one.Relay = "op:0:x:1"
		h.Show("op", one)
	}
	h.Show("op", piece("text", "from the server"))
	h.Show("op", engine.Update{Kind: "left"})
	h.Close(t.Context())
	var got []string
	for _, id := range w.ids {
		if event := js.AsObject(must(js.Parse(string(w.bodies[id])))); event.Get("type") == "stream_chunk" {
			got = append(got, string(js.Stringify([]any{js.AsObject(event.Get("data")).Get("relayCallId")})))
		}
	}
	same(t, got, `["op:0:x:1"]`, `["op:0:x:1"]`, `["op:0:x:1"]`, `[null]`)
}

// A worker can have a turn again before it let go of it.
func TestATurnThatComesBackReplacesItsView(t *testing.T) {
	t.Parallel()
	w := newWindow()
	h := New(Config{Open: w.open, Route: route, Pause: time.Millisecond})
	h.Show("op", claimed(scope()))
	h.Show("op", piece("text", "a"))
	h.Show("op", claimed(scope()))
	h.Show("op", engine.Update{Kind: "left"})
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	h.Close(ctx)
	if ctx.Err() != nil {
		t.Error("the view before is never closed")
	}
}

// Clients order the news by it. Text that had to queue is no newer for that.
func TestTextIsOfTheMomentItCame(t *testing.T) {
	t.Parallel()
	w := newWindow()
	w.away = 1
	h := New(Config{Open: w.open, Route: route})
	h.Show("op", claimed(scope()))
	h.Show("op", piece("text", "a"))
	time.Sleep(20 * time.Millisecond)
	joined := time.Now().UnixMilli()
	h.Show("op", piece("text", "b"))
	time.Sleep(20 * time.Millisecond)
	h.Show("op", engine.Update{Kind: "step_complete", Data: js.Obj("phase", "model_wait")})
	h.Show("op", engine.Update{Kind: "left"})
	h.Close(t.Context())
	same(t, w.lines(false), "text ab@0", "step_complete")
	at := map[string]float64{}
	for _, body := range w.bodies {
		event := js.AsObject(must(js.Parse(string(body))))
		at[js.AsString(event.Get("type"))] = event.Get("timestamp").(float64)
	}
	if text := at["stream_chunk"]; text < float64(joined) || text >= at["step_complete"] {
		t.Fatal(joined, at)
	}
}

func must(value any, err error) any {
	if err != nil {
		panic(err)
	}
	return value
}

func TestTurnIsShownInOrder(t *testing.T) {
	t.Parallel()
	for name, trouble := range map[string]func(*window){
		"well": func(*window) {}, "away": func(w *window) { w.away = 2 }, "lost answers": func(w *window) { w.lost = 2 },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			w := newWindow()
			trouble(w)
			h := New(Config{Open: w.open, Route: route})
			end := ended(scope())
			play(h, scope(), end)
			if err := h.Settle(t.Context(), end); err != nil {
				t.Fatal(err)
			}
			got := strings.Join(w.lines(false), "|")
			// How the text is cut depends on the time.
			got = strings.NewReplacer(
				"text hé@0|text llo@3", "text héllo@0", "text hél@0|text lo@4", "text héllo@0", "text hé@0|text l@3|text lo@4", "text héllo@0",
			).Replace(got)
			if want := "stream_start|text héllo@0|reasoning hm|text !@6|stream_end|" + ending0; got != want {
				t.Fatalf("got  %s\nwant %s", got, want)
			}
			if w.ends < 1 || w.inits[0].UserID != "u" || w.inits[0].TopicID != "tpc" || w.inits[len(w.inits)-1] != w.inits[0] {
				t.Fatalf("%d ends, %+v", w.ends, w.inits)
			}
		})
	}
}

func TestChangesAreNumberedForEachAudience(t *testing.T) {
	t.Parallel()
	s := scope()
	s.WorkspaceId = new("ws")
	w := newWindow()
	h := New(Config{Open: w.open, Route: route})
	h.Show("op", claimed(s))
	h.Show("op", engine.Update{Kind: "parked", Data: js.Obj("status", "waiting_for_human")})
	h.Show("op", engine.Update{Kind: "left"})
	h.Close(t.Context())
	same(t, w.lines(true),
		`workspace 1 turn.updated {"status":"running"}`,
		`owner 1 turn.updated {"status":"running","turnId":"op","operationId":"op","generation":3,"assistantMessageId":"a1"}`,
		`workspace 2 turn.updated {"status":"waiting","reason":"waiting_for_human"}`,
		`owner 2 turn.updated {"status":"waiting","turnId":"op","operationId":"op","generation":3,"assistantMessageId":"a1","reason":"waiting_for_human"}`)
}

// The gateway tells clients from before this engine to stop while a person has to answer.
func TestSaysWhatATurnWaitsForUntilItGoesOn(t *testing.T) {
	t.Parallel()
	for _, visitor := range []bool{false, true} {
		s := scope()
		if visitor {
			s.Visitor = &agentruntimev1.Visitor{}
		}
		w := newWindow()
		h := New(Config{Open: w.open, Route: route})
		h.Show("op", claimed(s))
		for _, reason := range []string{"waiting_for_human", "waiting_for_async_tool"} {
			h.Show("op", engine.Update{Kind: "parked", Data: js.Obj("status", reason)})
			h.Show("op", engine.Update{Kind: "resumed"})
		}
		h.Show("op", engine.Update{Kind: "left"})
		h.Close(t.Context())
		var reasons []string
		for _, line := range w.lines(true) {
			_, reason, _ := strings.Cut(line, `"reason":"`)
			reasons = append(reasons, strings.TrimSuffix(reason, `"}`))
		}
		same(t, reasons, "", "waiting_for_human", "", "waiting_for_async_tool", "")
	}
}

// A browser that is connected already learns of the calls it may run, and
// nobody else does.
func TestOpenCallsAreAnnouncedToTheOwner(t *testing.T) {
	t.Parallel()
	s := scope()
	s.WorkspaceId = new("ws")
	w := newWindow()
	h := New(Config{Open: w.open, Route: route})
	call := func(id string) *js.Object {
		return js.Obj("call", js.Obj("id", "call-"+id, "arguments", "private"), "dispatchId", "d/"+id)
	}
	h.Show("op", claimed(s))
	h.Show("op", engine.Update{Kind: "tool_execute", Data: call("0")})
	h.Show("op", engine.Update{Kind: "tool_execute", Data: call("1")})
	h.Show("op", engine.Update{Kind: "tool_input_required", Data: js.Obj("dispatchId", "d/2")})
	for _, id := range []string{"0", "1"} {
		h.Show("op", engine.Update{Kind: "tool_end", Data: js.Obj("payload", js.Obj("toolCalling", js.Obj("id", "call-"+id)))})
	}
	h.Show("op", engine.Update{Kind: "compression_start"})
	h.Show("op", engine.Update{Kind: "left"})
	h.Close(t.Context())
	const own = `turn.updated {"status":"running","turnId":"op","operationId":"op","generation":3,"assistantMessageId":"a1"`
	same(t, slices.DeleteFunc(w.lines(true), func(line string) bool { return line == "tool_end" }),
		`workspace 1 turn.updated {"status":"running"}`, `owner 1 `+own+`}`,
		`workspace 2 turn.updated {"status":"running"}`, `owner 2 `+own+`,"openCalls":["d/0"]}`,
		`workspace 3 turn.updated {"status":"running"}`, `owner 3 `+own+`,"openCalls":["d/0","d/1"]}`,
		`workspace 4 turn.updated {"status":"running"}`, `owner 4 `+own+`,"openCalls":["d/0","d/1"]}`,
		`workspace 5 turn.updated {"status":"running"}`, `owner 5 `+own+`}`)
}

func TestVisitorDoesNotLearnWhatItRunsOn(t *testing.T) {
	t.Parallel()
	s := scope()
	s.Visitor = &agentruntimev1.Visitor{UserId: "guest"}
	w := newWindow()
	h := New(Config{Open: w.open, Route: route})
	end := ended(s)
	play(h, s, end)
	h.Close(t.Context())
	for id, body := range w.bodies {
		for _, secret := range []string{`"model"`, `"provider"`, `"usage"`, `"cost"`, `"owner"`, "pendingCount"} {
			if strings.Contains(string(body), secret) {
				t.Errorf("%s has %s: %s", id, secret, body)
			}
		}
	}
	if w.inits[0].UserID != "guest" || w.inits[0].Scope != "visitor" || w.inits[0].TopicID != "" {
		t.Fatalf("%+v", w.inits[0])
	}
}

// The end reaches the gateway even if the process that ran the turn is gone,
// and is not sent again by one that did.
func TestSettle(t *testing.T) {
	t.Parallel()
	w := newWindow()
	h := New(Config{Open: w.open, Route: route})
	end := ended(scope())
	w.away = 1
	if h.Settle(t.Context(), end) == nil {
		t.Fatal("settled without a gateway")
	}
	if err := h.Settle(t.Context(), end); err != nil {
		t.Fatal(err)
	}
	same(t, w.lines(true), ending0)
	// The same from the process that ran it.
	other := New(Config{Open: w.open, Route: route})
	play(other, scope(), end)
	other.Close(t.Context())
	before := len(w.inits)
	if err := other.Settle(t.Context(), end); err != nil || len(w.inits) != before {
		t.Fatal("settled twice", err)
	}
	old := ended(scope())
	old.OccurredAtMs -= 11 * 60_000
	w.away = 1
	if err := h.Settle(t.Context(), old); err != nil {
		t.Fatal("an end from long ago holds up the events", err)
	}
	w.away = 0
	w.refuse["agent_runtime_end"] = "stale_publisher"
	if err := h.Settle(t.Context(), end); err != nil {
		t.Fatal("a later owner has the turn", err)
	}
	w.refuse["agent_runtime_end"] = "bridge_rejected"
	if h.Settle(t.Context(), end) == nil {
		t.Fatal("a refusal for now counts as delivered")
	}
}

func TestOneBadEventDoesNotStopTheRest(t *testing.T) {
	t.Parallel()
	w := newWindow()
	w.refuse["poison"] = "invalid_event"
	h := New(Config{Open: w.open, Route: route})
	h.Show("op", claimed(scope()))
	h.Show("op", engine.Update{Kind: "tool_start", Data: js.Obj("poison", true)})
	h.Show("op", engine.Update{Kind: "tool_end", Data: js.Obj("isSuccess", true, "result", js.Obj("content", strings.Repeat("x", 2<<20)))})
	h.Show("op", engine.Update{Kind: "left"})
	h.Close(t.Context())
	same(t, w.lines(false), "tool_end")
	for _, body := range w.bodies {
		if len(body) > mostEvent {
			t.Fatal(len(body))
		}
	}
}

// Offering it again cannot help, and what follows would wait.
func TestAnEventThatNeverFitsIsOfferedOnce(t *testing.T) {
	t.Parallel()
	w := newWindow()
	w.refuse["huge"] = agentgateway.TooLarge
	h := New(Config{Open: w.open, Route: route})
	h.Show("op", claimed(scope()))
	h.Show("op", engine.Update{Kind: "tool_start", Data: js.Obj("huge", true)})
	h.Show("op", engine.Update{Kind: "tool_end", Data: js.Obj("isSuccess", true)})
	h.Show("op", engine.Update{Kind: "left"})
	h.Close(t.Context())
	same(t, w.lines(false), "tool_end")
	if len(w.inits) != 1 {
		t.Fatal("connections", len(w.inits))
	}
}

func TestBacklogIsBounded(t *testing.T) {
	t.Parallel()
	w := newWindow()
	w.away = 1 << 30
	h := New(Config{Open: w.open, Route: route})
	h.Show("op", claimed(scope()))
	h.Show("op", engine.Update{Kind: "stream_start", Answer: "a1", Call: "c1", Data: js.Obj()})
	text := strings.Repeat("é", 30<<10)
	for range 200 {
		h.Show("op", piece("text", text))
		h.Show("op", engine.Update{Kind: "tool_end", Data: js.Obj("result", text)})
	}
	h.mu.Lock()
	l := h.turns["op"]
	h.mu.Unlock()
	l.out.mu.Lock()
	size, sum := l.out.waiting, 0
	for _, i := range l.out.queue {
		sum += i.size()
	}
	l.out.mu.Unlock()
	if size > mostWaiting || size != sum {
		t.Fatal(size, sum)
	}
	// What a window reads now is complete.
	view := h.Read("op", "owner", 0)
	var shown struct{ Text string }
	if json.Unmarshal([]byte(view.GetViewJson()), &shown) != nil || shown.Text != strings.Repeat(text, 200) {
		t.Fatal(len(shown.Text))
	}
	w.mu.Lock()
	w.away = 0
	w.mu.Unlock()
	h.Show("op", engine.Update{Kind: "ended", Data: ended(scope())})
	h.Show("op", engine.Update{Kind: "left"})
	h.Close(t.Context())
	if got := w.lines(false); got[len(got)-1] != ending0 {
		t.Fatal(got[len(got)-1])
	}
}

func TestRead(t *testing.T) {
	t.Parallel()
	w := newWindow()
	h := New(Config{Open: w.open, Route: route})
	if h.Read("op", "owner", 0) != nil {
		t.Fatal("read a turn that is not here")
	}
	h.Show("op", claimed(scope()))
	h.Show("op", engine.Update{Kind: "stream_start", Answer: "a1", Call: "c1", Data: js.Obj("model", "m", "provider", "p")})
	h.Show("op", piece("text", "hel"))
	h.Show("op", piece("tool_calls", []any{js.Obj("id", "t1")}))
	h.Show("op", engine.Update{Kind: "tool_execute", Data: js.Obj("toolCallId", "t1", "dispatchId", "d")})
	owner := h.Read("op", "owner", 0)
	want := `{"status":"running","messageId":"a1","llmCallId":"c1","text":"hel","reasoning":"","toolsCalling":[{"id":"t1"}],"model":"m","provider":"p","stepIndex":0,"generation":3,"historyRev":4,"openCalls":[{"toolCallId":"t1","dispatchId":"d","kind":"tool_execute"}]}`
	if owner.GetViewJson() != want || owner.GetEpoch() != 2 || owner.GetViewSeq() != 2 || len(owner.GetLlmCalls()) != 1 || owner.GetLlmCalls()[0].GetFirstTokenAtMs() == 0 {
		t.Fatalf("%v", owner)
	}
	if again := h.Read("op", "owner", 2); again.GetViewJson() != "" || !again.GetFound() {
		t.Fatalf("%v", again)
	}
	if visitor := h.Read("op", "visitor", 0); strings.Contains(visitor.GetViewJson(), `"model"`) || visitor.GetLlmCalls() != nil {
		t.Fatalf("%v", visitor)
	}
	h.Show("op", engine.Update{Kind: "tool_end", Data: js.Obj("payload", js.Obj("toolCalling", js.Obj("id", "t1")))})
	if left := h.Read("op", "owner", 0); !strings.Contains(left.GetViewJson(), `"openCalls":[]`) {
		t.Fatalf("%v", left)
	}
	h.Show("op", engine.Update{Kind: "left"})
}

// A window that joins while the model is silent has to say so, and one that
// joins later must not.
func TestReadWhileAModelIsSlow(t *testing.T) {
	t.Parallel()
	w := newWindow()
	h := New(Config{Open: w.open, Route: route})
	h.Show("op", claimed(scope()))
	h.Show("op", engine.Update{Kind: "stream_start", Answer: "a1", Call: "c1", Data: js.Obj("model", "m", "provider", "p")})
	since := float64(time.Now().Add(-3 * time.Minute).UnixMilli())
	says := func(state string) {
		h.Show("op", engine.Update{Kind: "step_complete", Answer: "a1", Call: "c1", Data: js.Obj("phase", "model_wait", "modelWait",
			js.Obj("at", since+120_000, "elapsedMs", 120_000.0, "llmCallId", "c1", "since", since, "state", state))})
	}
	read := func(who string) *js.Object {
		value, _ := js.Parse(h.Read("op", who, 0).GetViewJson())
		return js.AsObject(js.AsObject(value).Get("modelWait"))
	}
	for _, over := range []string{"resumed", "ended"} {
		says("stream_idle")
		for _, who := range []string{"owner", "visitor"} {
			got := read(who)
			if lasted, _ := got.Get("elapsedMs").(float64); got.Get("state") != "stream_idle" || got.Get("since") != since || lasted < 180_000 || lasted > 200_000 {
				t.Fatalf("%s: %s", who, js.Stringify(got))
			}
		}
		says(over)
		if got := read("owner"); got != nil {
			t.Fatalf("%s", js.Stringify(got))
		}
	}
	says("stream_idle")
	h.Show("op", engine.Update{Kind: "stream_start", Answer: "a1", Call: "c2", Data: js.Obj()})
	if got := read("owner"); got != nil {
		t.Fatalf("%s", js.Stringify(got))
	}
	h.Show("op", engine.Update{Kind: "left"})
	h.Close(t.Context())
	if sent := strings.Join(w.lines(false), "\n"); strings.Count(sent, "step_complete") != 5 {
		t.Fatal(sent)
	}
}

// The worker before this one had opened a call. It is there until its result.
func TestReadAfterATakeover(t *testing.T) {
	t.Parallel()
	w := newWindow()
	h := New(Config{Open: w.open, Route: route})
	begun := claimed(scope())
	begun.Data.(*engine.Claimed).Open = []*js.Object{js.Obj("dispatchId", "d", "call", js.Obj("id", "t1"), "kind", "tool_execute")}
	h.Show("op", begun)
	if view := h.Read("op", "owner", 0).GetViewJson(); !strings.Contains(view, `"openCalls":[{"dispatchId":"d","call":{"id":"t1"},"kind":"tool_execute"}]`) {
		t.Fatal(view)
	}
	h.Show("op", engine.Update{Kind: "tool_end", Data: js.Obj("payload", js.Obj("toolCalling", js.Obj("id", "t1")))})
	if view := h.Read("op", "owner", 0).GetViewJson(); !strings.Contains(view, `"openCalls":[]`) {
		t.Fatal(view)
	}
	h.Show("op", engine.Update{Kind: "left"})
}

// A view is written out while the turn goes on.
func TestReadTimesDoNotChange(t *testing.T) {
	t.Parallel()
	w := newWindow()
	h := New(Config{Open: w.open, Route: route})
	h.Show("op", claimed(scope()))
	h.Show("op", engine.Update{Kind: "stream_start", Answer: "a1", Call: "c1", Data: js.Obj("model", "m")})
	view := h.Read("op", "owner", 0)
	var others sync.WaitGroup
	others.Go(func() {
		h.Show("op", piece("text", "hello"))
		h.Show("op", engine.Update{Kind: "stream_end", Answer: "a1", Call: "c1", Data: js.Obj()})
	})
	if _, err := proto.Marshal(view); err != nil {
		t.Fatal(err)
	}
	others.Wait()
	if call := view.GetLlmCalls()[0]; call.GetState() != "sent" || call.GetFirstTokenAtMs() != 0 || call.GetFinishedAtMs() != 0 {
		t.Fatal("a view that was read before has", call)
	}
}

func TestStreamRetryClearsPartialState(t *testing.T) {
	t.Parallel()
	w := newWindow()
	h := New(Config{Open: w.open, Route: route})
	h.Show("op", claimed(scope()))
	h.Show("op", engine.Update{Kind: "stream_start", Answer: "a1", Call: "c1", Data: js.Obj("model", "m", "provider", "lobehub")})
	h.Show("op", piece("reasoning", "half thought"))
	h.Show("op", piece("text", "half text"))
	h.Show("op", piece("tool_calls", []any{js.Obj("id", "t1")}))
	h.Show("op", engine.Update{Kind: "stream_retry", Answer: "a1", Call: "c1", Data: js.Obj("attempt", 2.0, "delayMs", 1000.0, "errorType", "ProviderStreamInterrupted", "maxAttempts", 4.0)})

	view := h.Read("op", "owner", 0)
	if view == nil {
		t.Fatal("expected view after stream_retry")
	}
	var shown struct {
		Text         string `json:"text"`
		Reasoning    string `json:"reasoning"`
		ToolsCalling []any  `json:"toolsCalling"`
	}
	if err := json.Unmarshal([]byte(view.GetViewJson()), &shown); err != nil {
		t.Fatal(err)
	}
	if shown.Text != "" || shown.Reasoning != "" || len(shown.ToolsCalling) != 0 {
		t.Fatalf("expected cleared stream state on retry, got %+v", shown)
	}
	if len(view.GetLlmCalls()) != 1 || view.GetLlmCalls()[0].GetState() != "failed" {
		t.Fatalf("expected failed call timing, got %+v", view.GetLlmCalls())
	}
	h.Show("op", engine.Update{Kind: "left"})
}

// The route of a start is a placeholder. What counts is where the gateway is
// when a turn is shown, and it can be away or move meanwhile.
func TestAnEventGoesWhereTheGatewayIs(t *testing.T) {
	t.Parallel()
	w := newWindow()
	asked := 0
	w.refuse["held"] = "invalid_event"
	h := New(Config{Open: w.open, Route: func(context.Context) (*agentruntimev1.GatewayRoute, error) {
		if asked++; asked == 1 {
			return nil, errors.New("away")
		}
		return &agentruntimev1.GatewayRoute{AgentAuthority: "edge", AgentRouteVersion: uint64(asked)}, nil
	}})
	h.Show("op", claimed(scope()))
	h.Show("op", engine.Update{Kind: "tool_start", Data: js.Obj("held", true)})
	h.Show("op", engine.Update{Kind: "left"})
	h.Close(t.Context())
	if len(w.lines(true)) != 1 || len(w.inits) < 2 {
		t.Fatal(w.lines(true), w.inits)
	}
	for i, init := range w.inits {
		if init.AgentAuthority != "edge" || init.RouteVersion != uint64(i+2) || init.StreamID != "op:2" {
			t.Fatalf("%+v", w.inits)
		}
	}
}
