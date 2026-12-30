package engine

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// instructed adds an instruction to the end of the conversation that has no row,
// as a member of a group gets one.
func instructed(r *agentruntimev1.StartRequest) *agentruntimev1.StartRequest {
	const end = `}]},`
	head, tail, _ := strings.Cut(r.Context.MaterialsJson, end)
	_, stored, _ := strings.Cut(head, `"messages":`)
	r.Context.MaterialsJson = head + `},{"role":"user","content":"Compute."}]},"storedMessages":` + stored + "}]," + tail
	return r
}

// The request that follows the last step has the instruction, whichever worker
// sends it and whatever was stored meanwhile.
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
		begin func(w *world) *agentruntimev1.StartRequest
		want  string
	}{
		"one tool at a time": {func(w *world) *agentruntimev1.StartRequest {
			steps(w, one, one)
			return instructed(w.request())
		}, start + "\nuser: Compute." + step + step},
		"a limit counts answers and never leaves it out": {func(w *world) *agentruntimev1.StartRequest {
			steps(w, one, one)
			r := instructed(w.request())
			r.Context.MaterialsJson = strings.NewReplacer(
				`"systemRole"`, `"enableHistoryCount":true,"systemRole"`, `"chatConfig":{}`, `"chatConfig":{"historyCount":0}`,
			).Replace(r.Context.MaterialsJson)
			return r
		}, "system: Be brief.\nuser: Compute." + step + step},
		"two tools at once": {func(w *world) *agentruntimev1.StartRequest {
			steps(w, two, one)
			return instructed(w.request())
		}, start + "\nuser: Compute.\nassistant:  +2\ntool: x\ntool: x" + step},
		"two tools at once, and a recording from before the rows were sent": {func(w *world) *agentruntimev1.StartRequest {
			steps(w, two, one)
			r := instructed(w.request())
			r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"storedMessages"`, `"unknown"`, 1)
			return r
		}, start + "\nuser: Compute.\nassistant:  +2\ntool: x\ntool: x" + step},
		"the user writes": {func(w *world) *agentruntimev1.StartRequest {
			steps(w, one)
			var once sync.Once
			w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				once.Do(func() { w.steer("more") })
				return gives("x")(ctx, r, receive)
			}
			return instructed(w.request())
		}, start + "\nuser: Compute." + step + "\nuser: more"},
	} {
		t.Run(name, func(t *testing.T) {
			if got := survives(t, c.begin, func(*world) {}, "done", "done"); got != c.want {
				t.Fatalf("got  %s\nwant %s", got, c.want)
			}
		})
	}
}

// Somebody can write in the same conversation at any time: a question of their
// own, or a message to another run. Beside an instruction that is not stored the
// turn takes in only what was sent to it, wherever it hears of the rest.
func TestWhatIsSentToOthersStaysOut(t *testing.T) {
	const (
		start = "system: Be brief.\nuser: hi\nuser: Compute."
		done  = "\nassistant:  +2\ntool: x\ntool: spoke"
	)
	waits := func(w *world) {
		w.replies = []reply{says("", `read {}`, `write {}`), says("done")}
		w.tools["read"] = gives("x")
		w.tools["write"] = func(_ context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
			return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: &agentruntimev1.Deferred{Reason: "child", ChildTurnId: "op2"}}})
		}
	}
	answer := func(w *world, metadata, messages string) {
		event(w, (*agentruntimev1.TurnEvent).GetParked)
		w.signal("r", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{
			DispatchId: "a1/1", Content: "spoke", Success: true, MetadataJson: metadata, MessagesJson: messages,
		}}})
	}
	const member = `{"id":"m1","role":"assistant","content":"m1 says","agentId":"helper","parentId":"q","metadata":{"orchestrationRole":"member"}}`
	for kind, other := range map[string]string{
		"a question":                 `{"id":"x","role":"user","content":"not for you","parentId":"q"}`,
		"a message to another run":   `{"id":"x","role":"user","content":"not for you","parentId":"a1","metadata":{"steer":true,"steerOperationId":"op2"}}`,
		"one that was sent now":      `{"id":"x","role":"user","content":"not for you","parentId":"a1","metadata":{"steer":true,"steerOperationId":null}}`,
		"an older one, below others": `{"id":"x","role":"user","content":"not for you","parentId":"m1","metadata":{"steer":true}}`,
	} {
		for source, play := range map[string]func(w *world){
			"stored while the turn began": func(w *world) {
				r := instructed(w.request())
				head, tail, _ := strings.Cut(r.Context.MaterialsJson, `"storedMessages":[`)
				at := strings.Index(tail, `}],`) + 1
				r.Context.MaterialsJson = head + `"storedMessages":[` + tail[:at] + "," + other + tail[at:]
				w.start(r)
				w.engine()
				answer(w, `{"mergeState":true}`, "")
			},
			"told by a member": func(w *world) {
				w.start(instructed(w.request()))
				w.engine()
				answer(w, `{"mergeState":true}`, "["+member+","+other+"]")
			},
			"read again with the whole conversation": func(w *world) {
				w.start(instructed(w.request()))
				w.engine()
				event(w, (*agentruntimev1.TurnEvent).GetParked)
				var rows []string
				w.ok(w.sql.QueryRow(context.Background(), `SELECT array_agg(id ORDER BY metadata #>> '{turnAction,actionId}') FROM messages WHERE role = 'tool'`).Scan(&rows))
				own := fmt.Sprintf(`{"id":"a1","role":"assistantGroup","parentId":"q","content":"","children":[{"id":"a1","content":"","tools":[
					{"id":"call_read_0","identifier":"files","apiName":"read","arguments":"{}","type":"builtin","result_msg_id":%q,"result":{"id":%[1]q,"content":""}},
					{"id":"call_write_1","identifier":"files","apiName":"write","arguments":"{}","type":"builtin","result_msg_id":%q,"result":{"id":%[2]q,"content":""}}]}]}`, rows[0], rows[1])
				answer(w, `{"mergeState":true,"wholeConversationAt":1}`, `[{"id":"q","role":"user","content":"hi"},`+own+","+member+","+other+"]")
			},
		} {
			t.Run(kind+" "+source, func(t *testing.T) {
				w := newWorld(t)
				w.exec(`INSERT INTO messages (id, role, content, user_id, topic_id) VALUES ('m1', 'assistant', 'm1 says', 'u', 'tpc'), ('x', 'user', 'not for you', 'u', 'tpc')`)
				waits(w)
				play(w)
				w.finished("done", "done")
				w.equal(w.sent(1), start+done)
			})
		}
	}
}

// A summary takes the place of what it covers, and the instruction stays.
func TestASummaryAndAnInstructionThatIsNotStored(t *testing.T) {
	last := survives(t, func(w *world) *agentruntimev1.StartRequest {
		return instructed(w.long(byHistory(says("done"))))
	}, func(*world) {}, "done", "done")
	if !strings.Contains(last, "they talked") || !strings.HasSuffix(last, "\nuser: hi\nuser: Compute.") {
		t.Fatal(last)
	}
}

// Members that answer side by side share a history. One may have put it into a
// summary by the time another needs to. That summary stands for it there too,
// and the new one covers the rest. While it is not written, its messages stay.
func TestAHistoryThatAnotherMemberSummarized(t *testing.T) {
	for content, order := range map[string][]string{
		"they met": {"they met", "they talked", "user: hi", "user: Compute."},
		"...":      {"user: 0 words", "assistant: 3 words", "they talked", "user: hi", "user: Compute."},
	} {
		t.Run(content, func(t *testing.T) {
			last := survives(t, func(w *world) *agentruntimev1.StartRequest {
				r := instructed(w.long(byHistory(says("done"))))
				w.exec(`INSERT INTO message_groups (id, topic_id, user_id, type, content) VALUES ('g0', 'tpc', 'u', 'compression', $1)`, content)
				w.exec(`UPDATE messages SET message_group_id = 'g0' WHERE id BETWEEN 'h00' AND 'h03'`)
				return r
			}, func(w *world) {
				w.is(`4`, `SELECT count(*) FROM messages WHERE message_group_id = 'g0'`)
			}, "done", "done")
			at := 0
			for _, part := range order {
				found := strings.Index(last[at:], part)
				if found < 0 {
					t.Fatalf("%q is not where it belongs in\n%s", part, last)
				}
				at += found
			}
			if strings.Contains(last, "user: 0 words") != (content == "...") || strings.Contains(last, "user: 4 words") {
				t.Fatal(last)
			}
		})
	}
}

// The history can hold the empty answer another member started with. The summary
// of its own steps covers that, but says nothing this member has read.
func TestAMemberThatSummarizedItsOwnSteps(t *testing.T) {
	last := survives(t, func(w *world) *agentruntimev1.StartRequest {
		r := instructed(w.long(byHistory(says("done"))))
		w.exec(`INSERT INTO message_groups (id, topic_id, user_id, type, content) VALUES ('g0', 'tpc', 'u', 'compression', 'they met')`)
		w.exec(`UPDATE messages SET message_group_id = 'g0' WHERE id = 'h01'`)
		return r
	}, func(*world) {}, "done", "done")
	if strings.Contains(last, "they met") || !strings.Contains(last, "they talked") || !strings.Contains(last, "assistant: 1 words") {
		t.Fatal(last)
	}
}

// Whoever takes a message back before it joined changes nothing.
func TestAMessageWithdrawnBesidesAnInstructionThatIsNotStored(t *testing.T) {
	w := newWorld(t)
	var sent, withdrawn sync.Once
	var joining atomic.Bool
	w.replies = []reply{says("", `read {}`), says("done")}
	w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		sent.Do(func() { w.steer("back"); joining.Store(true) })
		return gives("x")(ctx, r, receive)
	}
	w.allowing = func() {
		if joining.Load() {
			withdrawn.Do(func() {
				w.signal("w", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_WithdrawSteer{WithdrawSteer: &agentruntimev1.WithdrawSteer{Id: "back"}}})
			})
		}
	}
	w.start(instructed(w.request()))
	w.engine()
	w.finished("done", "done")
	w.equal(w.sent(1), "system: Be brief.\nuser: hi\nuser: Compute.\nassistant:  +1\ntool: x")
}

// A child can hand in its answer before the call says that it waits for one.
// Something else went on with the turn then as well, and the instruction stays. A
// result that only lost its connection comes the same way, but is one of the turn.
func TestAnEarlyAnswerBesidesAnInstructionThatIsNotStored(t *testing.T) {
	const want = "system: Be brief.\nuser: hi\nuser: Compute.\nassistant:  +1\ntool: it says"
	for signal, calls := range map[string]string{
		"tool_result:child:op2": `0`,
		"tool_result:group:d":   `0`,
		"device_result:d":       `0`,
		"tool_result:call":      `1`,
	} {
		t.Run(signal, func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{says("", `write {}`), says("done")}
			w.tools["write"] = func(_ context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				w.signal(signal, &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_ToolResult{ToolResult: &agentruntimev1.ToolResult{DispatchId: r.GetDispatchId(), Content: "it says", Success: true}}})
				time.Sleep(300 * time.Millisecond)
				return receive(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Deferred{Deferred: &agentruntimev1.Deferred{Reason: "child", ChildTurnId: "op2"}}})
			}
			w.start(instructed(w.request()))
			w.engine()
			w.finished("done", "done")
			w.equal(w.sent(1), want)
			w.is(calls, `SELECT tool_calls FROM agent_operations WHERE id = 'op'`)
		})
	}
}

// Workers from before the messages were kept in memory save only the rows. A
// turn that was theirs meanwhile goes on with those.
func TestATurnOfAnOlderWorkerGoesOnWithItsRows(t *testing.T) {
	start := &agentruntimev1.StartRequest{Context: &agentruntimev1.TurnContext{MaterialsJson: `{"input":{"messages":[{"id":"q","role":"user","content":"hi"},{"role":"user","content":"Compute."}]},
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
			turn := &turn{claim: &state.Claim{Parts: parts}, plan: &plan{start: start, materials: materials}}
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
	for name, begin := range map[string]func(*agentruntimev1.StartRequest) *agentruntimev1.StartRequest{
		"in memory": instructed,
		"in a row":  func(r *agentruntimev1.StartRequest) *agentruntimev1.StartRequest { return r },
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.tools["read"] = gives("x")
			w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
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
		begin func(*agentruntimev1.StartRequest) *agentruntimev1.StartRequest
		want  string
	}{
		"in memory": {instructed, "lookItUp"},
		"in a row":  {func(r *agentruntimev1.StartRequest) *agentruntimev1.StartRequest { return r }, "lookItUp____lookItUp"},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.replies = []reply{func(ctx context.Context, r *Request) (*modelruntime.Completion, error) {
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
