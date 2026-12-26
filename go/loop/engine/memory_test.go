package engine

import (
	"context"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/agent/js"
	"github.com/lobehub/lobehub/go/agent/ledger"
	loopv1 "github.com/lobehub/lobehub/go/gen/lobehub/loop/v1"
	"github.com/lobehub/lobehub/go/loop/provider"
)

// instructed adds an instruction to the end of the conversation that has no row,
// as a member of a group gets one.
func instructed(r *loopv1.StartRequest) *loopv1.StartRequest {
	const end = `}]},`
	head, tail, _ := strings.Cut(r.Context.MaterialsJson, end)
	_, stored, _ := strings.Cut(head, `"messages":`)
	r.Context.MaterialsJson = head + `},{"role":"user","content":"Compute."}]},"storedMessages":` + stored + "}]," + tail
	return r
}

// The request that follows the last step has the instruction for as long as
// LobeHub goes on with the messages in memory, whichever worker sends it.
func TestAnInstructionThatIsNotStored(t *testing.T) {
	const (
		start = "system: Be brief.\nuser: hi"
		step  = "\nassistant:  +1\ntool: x"
	)
	steps := func(w *world, steps ...reply) {
		w.replies = []reply{byHistory(append(steps, says("done"))...)}
		w.tools["read"] = gives("x")
	}
	one, two := says("", `read {}`), says("", `read {}`, `read {"path":"b"}`)
	for name, c := range map[string]struct {
		begin func(w *world) *loopv1.StartRequest
		want  string
	}{
		"one tool at a time": {func(w *world) *loopv1.StartRequest {
			steps(w, one, one)
			return instructed(w.request())
		}, start + "\nuser: Compute." + step + step},
		"a limit counts every message": {func(w *world) *loopv1.StartRequest {
			steps(w, one, one)
			r := instructed(w.request())
			r.Context.MaterialsJson = strings.NewReplacer(
				`"systemRole"`, `"enableHistoryCount":true,"systemRole"`, `"chatConfig":{}`, `"chatConfig":{"historyCount":3}`,
			).Replace(r.Context.MaterialsJson)
			return r
		}, "system: Be brief." + step + step},
		"two tools at once": {func(w *world) *loopv1.StartRequest {
			steps(w, two, one)
			return instructed(w.request())
		}, start + "\nassistant:  +2\ntool: x\ntool: x" + step},
		"two tools at once, and a recording from before the rows were sent": {func(w *world) *loopv1.StartRequest {
			steps(w, two, one)
			r := instructed(w.request())
			r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"storedMessages"`, `"unknown"`, 1)
			return r
		}, start + "\nassistant:  +2\ntool: x\ntool: x" + step},
		"the user writes": {func(w *world) *loopv1.StartRequest {
			steps(w, one)
			var once sync.Once
			w.tools["read"] = func(ctx context.Context, r *loopv1.ExecuteToolRequest, receive func(*loopv1.ExecuteToolEvent) error) error {
				once.Do(func() { w.steer("more") })
				return gives("x")(ctx, r, receive)
			}
			return instructed(w.request())
		}, start + step + "\nuser: more"},
	} {
		t.Run(name, func(t *testing.T) {
			if got := survives(t, c.begin, func(*world) {}, "done", "done"); got != c.want {
				t.Fatalf("got  %s\nwant %s", got, c.want)
			}
		})
	}
}

// A summary leaves the instruction at the end.
func TestASummaryAndAnInstructionThatIsNotStored(t *testing.T) {
	last := survives(t, func(w *world) *loopv1.StartRequest {
		return instructed(w.long(byHistory(says("done"))))
	}, func(*world) {}, "done", "done")
	if !strings.Contains(last, "they talked") || !strings.HasSuffix(last, "\nuser: hi\nuser: Compute.") {
		t.Fatal(last)
	}
}

// Whoever takes a message back before it joined changes nothing.
func TestAMessageWithdrawnBesidesAnInstructionThatIsNotStored(t *testing.T) {
	w := newWorld(t)
	var sent, withdrawn sync.Once
	var joining atomic.Bool
	w.replies = []reply{says("", `read {}`), says("done")}
	w.tools["read"] = func(ctx context.Context, r *loopv1.ExecuteToolRequest, receive func(*loopv1.ExecuteToolEvent) error) error {
		sent.Do(func() { w.steer("back"); joining.Store(true) })
		return gives("x")(ctx, r, receive)
	}
	w.allowing = func() {
		if joining.Load() {
			withdrawn.Do(func() {
				w.signal("w", &loopv1.SignalRequest{Kind: &loopv1.SignalRequest_WithdrawSteer{WithdrawSteer: &loopv1.WithdrawSteer{Id: "back"}}})
			})
		}
	}
	w.start(instructed(w.request()))
	w.engine()
	w.finished("done", "done")
	w.equal(w.sent(1), "system: Be brief.\nuser: hi\nuser: Compute.\nassistant:  +1\ntool: x")
}

// A child can hand in its answer before the call says that it waits for one.
// Something else went on with the turn then as well. A result that only lost its
// connection comes the same way, but is one of the turn.
func TestAnEarlyAnswerBesidesAnInstructionThatIsNotStored(t *testing.T) {
	for signal, c := range map[string]struct{ calls, want string }{
		"tool_result:child:op2": {`0`, "system: Be brief.\nuser: hi\nassistant:  +1\ntool: it says"},
		"tool_result:group:d":   {`0`, "system: Be brief.\nuser: hi\nassistant:  +1\ntool: it says"},
		"device_result:d":       {`0`, "system: Be brief.\nuser: hi\nassistant:  +1\ntool: it says"},
		"tool_result:call":      {`1`, "system: Be brief.\nuser: hi\nuser: Compute.\nassistant:  +1\ntool: it says"},
	} {
		t.Run(signal, func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{says("", `write {}`), says("done")}
			w.tools["write"] = func(_ context.Context, r *loopv1.ExecuteToolRequest, receive func(*loopv1.ExecuteToolEvent) error) error {
				w.signal(signal, &loopv1.SignalRequest{Kind: &loopv1.SignalRequest_ToolResult{ToolResult: &loopv1.ToolResult{DispatchId: r.GetDispatchId(), Content: "it says", Success: true}}})
				time.Sleep(300 * time.Millisecond)
				return receive(&loopv1.ExecuteToolEvent{Kind: &loopv1.ExecuteToolEvent_Deferred{Deferred: &loopv1.Deferred{Reason: "child", ChildTurnId: "op2"}}})
			}
			w.start(instructed(w.request()))
			w.engine()
			w.finished("done", "done")
			w.equal(w.sent(1), c.want)
			w.is(c.calls, `SELECT tool_calls FROM agent_operations WHERE id = 'op'`)
		})
	}
}

// Workers from before the messages were kept in memory save only the rows. A
// turn that was theirs meanwhile goes on with those.
func TestATurnOfAnOlderWorkerGoesOnWithItsRows(t *testing.T) {
	start := &loopv1.StartRequest{Context: &loopv1.TurnContext{MaterialsJson: `{"input":{"messages":[{"id":"q","role":"user","content":"hi"},{"role":"user","content":"Compute."}]},
		"storedMessages":[{"id":"q","role":"user","content":"hi"}]}`}}
	const (
		one = `{"id":"a1","role":"assistant","content":"one"}`
		two = `{"id":"a2","role":"assistant","content":"two"}`
	)
	for name, c := range map[string]struct {
		parts map[string]string
		want  string
	}{
		"nothing yet":          {nil, "q - "},
		"all of it is here":    {map[string]string{"row:00000000": one, "memory:00000000": one}, "q - a1 "},
		"it did all":           {map[string]string{"row:00000000": one}, "q a1 "},
		"it did the last part": {map[string]string{"row:00000000": one, "memory:00000000": one, "row:00000001": two}, "q a1 a2 "},
		"it wrote a summary":   {map[string]string{"base": `[{"id":"g","role":"compressedGroup"}]`, "memory:00000000": one, "row:00000000": two}, "g a2 "},
	} {
		t.Run(name, func(t *testing.T) {
			parts := map[string][]byte{}
			for part, value := range c.parts {
				parts[part] = []byte(value)
			}
			materials, err := parseObject(start.GetContext().GetMaterialsJson(), "materials")
			if err != nil {
				t.Fatal(err)
			}
			turn := &turn{claim: &ledger.Claim{Parts: parts}, plan: &plan{start: start, materials: materials}}
			turn.freshChange()
			if err := turn.recall(start); err != nil {
				t.Fatal(err)
			}
			got := ""
			for _, message := range turn.messages() {
				got += js.ToString(js.Coalesce(obj(message).Get("id"), "-")) + " "
			}
			if got != c.want {
				t.Fatalf("got %s, want %s", got, c.want)
			}
		})
	}
}

// Gemini signs a call. The rows have the signature too, but LobeHub leaves it
// out once it has put an answer and its tools together.
func TestTheSignatureOfACall(t *testing.T) {
	for name, begin := range map[string]func(*loopv1.StartRequest) *loopv1.StartRequest{
		"in memory": instructed,
		"in a row":  func(r *loopv1.StartRequest) *loopv1.StartRequest { return r },
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.tools["read"] = gives("x")
			w.replies = []reply{func(ctx context.Context, r *Request) (*provider.Completion, error) {
				c, err := says("", `read {}`)(ctx, r)
				obj(c.ToolCalls[0]).Set("thoughtSignature", "c2lnbmVk")
				return c, err
			}, says("done")}
			w.start(begin(w.request()))
			w.engine()
			w.finished("done", "done")
			w.equal(strings.Contains(w.whole(1), `"thoughtSignature":"c2lnbmVk"`), name == "in memory")
		})
	}
}

// A name that no tool has is stored as a tool of its own. The model reads what
// it wrote for as long as the messages are in memory, and the stored name after.
func TestANameThatNoToolHas(t *testing.T) {
	for name, c := range map[string]struct {
		begin func(*loopv1.StartRequest) *loopv1.StartRequest
		want  string
	}{
		"in memory": {instructed, "lookItUp"},
		"in a row":  {func(r *loopv1.StartRequest) *loopv1.StartRequest { return r }, "lookItUp____lookItUp"},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{func(ctx context.Context, r *Request) (*provider.Completion, error) {
				completion, err := says("", `read {}`)(ctx, r)
				obj(obj(completion.ToolCalls[0]).Get("function")).Set("name", "lookItUp")
				return completion, err
			}, says("done")}
			w.start(c.begin(w.request()))
			w.engine()
			w.finished("done", "done")
			if whole := w.whole(1); !strings.Contains(whole, `"name":"`+c.want+`"`) {
				t.Fatal(whole)
			}
		})
	}
}
