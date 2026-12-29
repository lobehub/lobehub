package replay

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/parity/request"
	"github.com/lobehub/lobehub/go/pkg/js"
)

const start = `{"scope":{"userId":"u","agentId":"agt","topicId":"tpc","branchId":"b","historyRev":"4","generation":"1"},
	"userMessageId":"q","assistantMessageId":"a1",
	"context":{"materialsJson":{"input":{"systemRole":"Be brief.","messages":[{"id":"q","role":"user","content":"hi","createdAt":1767323045000,"updatedAt":1767323045000}]},
		"model":{"agent":{"chatConfig":{}},"facts":{"cards":[{"id":"m","providerId":"p","abilities":{"functionCall":true}}]}}}},
	"toolset":{"enabledIds":["files"],
		"tools":[{"identifier":"files","source":"builtin","executor":"server","manifestJson":{"identifier":"files","meta":{"title":"Files"},"type":"builtin","api":[
			{"name":"read","description":"Reads","readOnly":true,"parameters":{"type":"object","properties":{"path":{"type":"string"}}}},
			{"name":"write","description":"Writes","parameters":{"type":"object","properties":{"path":{"type":"string"}}}},
			{"name":"remove","description":"Removes","humanIntervention":"required","parameters":{"type":"object","properties":{"path":{"type":"string"}}}}]}}],
		"definitionsJson":[{"function":{"description":"read","name":"files____read____builtin","parameters":{"type":"object","properties":{}}},"type":"function"}]},
	"approval":{"mode":"manual"},
	"route":{"provider":"p","model":"m","cardJson":{"id":"m","providerId":"p","contextWindowTokens":100000}}}`

func parse(text string) *js.Object {
	value, err := js.Parse(text)
	if err != nil {
		panic(fmt.Sprintf("%v in %s", err, text))
	}
	return js.AsObject(value)
}

// at finds the object under a path such as "start.context".
func at(root *js.Object, path string) *js.Object {
	for key := range strings.SplitSeq(path, ".") {
		root = js.AsObject(root.Get(key))
	}
	return root
}

func recording(iterations ...string) *js.Object {
	return parse(`{"v":1,"commit":"c","op":"op_1","start":` + start + `,"iterations":[` + strings.Join(iterations, ",") + `]}`)
}

// says is a recorded answer. A call is its name, its number and its arguments.
func says(text string, calls ...string) string {
	reason, list := "stop", []any{}
	for _, call := range calls {
		parts := strings.SplitN(call, " ", 3)
		reason = "tool_calls"
		list = append(list, js.Obj("id", parts[1], "type", "function", "function", js.Obj("name", "files____"+parts[0]+"____builtin", "arguments", parts[2])))
	}
	return `{"answer":` + string(js.Stringify(js.Obj("content", text, "reasoning", nil, "toolCalls", list, "finishReason", reason,
		"usage", js.Obj("totalInputTokens", 10.0, "totalOutputTokens", 5.0, "totalTokens", 15.0)))) + `}`
}

const busy = `{"error":{"errorType":"ProviderBizError","error":{"message":"overloaded","status":529},"provider":"p"}}`

// round is an iteration. More holds further fields.
func round(id string, step int, calls, more string) string {
	if more != "" {
		more = "," + more
	}
	return fmt.Sprintf(`{"step":%d,"assistantMessageId":%q,"at":%d,"calls":[%s]%s}`, step, id, 1767323045000+int64(step)*60_000, calls, more)
}

func results(items ...string) string { return `"toolResults":[` + strings.Join(items, ",") + `]` }

func gives(call, id, content string) string {
	return fmt.Sprintf(`{"toolCallId":%q,"messageId":%q,"content":%q,"pluginState":null,"error":null,"success":true}`, call, id, content)
}

type output struct {
	turn     *js.Object
	requests []*js.Object
	text     string
}

func play(t *testing.T, config Config, inputs ...*js.Object) []output {
	t.Helper()
	var lines []string
	for _, input := range inputs {
		lines = append(lines, string(js.Stringify(input)))
	}
	var out bytes.Buffer
	if _, err := Run(t.Context(), config, strings.NewReader(strings.Join(lines, "\n")), &out); err != nil {
		t.Fatal(err)
	}
	var all []output
	next := output{}
	for line := range strings.Lines(out.String()) {
		record := parse(line)
		next.text += line
		if record.Get("record") == "turn" {
			next.turn = record
			all = append(all, next)
			next = output{}
			continue
		}
		next.requests = append(next.requests, record)
	}
	if len(all) != len(inputs) {
		t.Fatalf("%d results for %d lines: %s", len(all), len(inputs), &out)
	}
	return all
}

// told is what the model reads, one line for each message.
func told(request *js.Object) string {
	var out []string
	messages, _ := js.AsArray(request.Get("messages"))
	for _, item := range messages {
		m := js.AsObject(item)
		text, _, _ := strings.Cut(js.ToString(m.Get("content")), "\n\n<!-- SYSTEM CONTEXT")
		if strings.HasPrefix(text, "<runtime_context") {
			continue
		}
		text, _, _ = strings.Cut(text, "\n\nNative media")
		if len(text) > 60 {
			text = text[:60]
		}
		line := js.AsString(m.Get("role")) + ": " + text
		calls, _ := js.AsArray(m.Get("tool_calls"))
		for _, call := range calls {
			line += " +" + js.AsString(js.AsObject(call).Get("id"))
		}
		out = append(out, line)
	}
	return strings.Join(out, "\n")
}

func places(requests []*js.Object) string {
	var out []string
	for _, r := range requests {
		out = append(out, fmt.Sprintf("%v:%v:%s:%v", r.Get("seq"), r.Get("step"), r.Get("kind"), r.Get("call")))
	}
	return strings.Join(out, " ")
}

func texts(value any) string {
	items, _ := js.AsArray(value)
	var out []string
	for _, item := range items {
		out = append(out, js.ToString(item))
	}
	return strings.Join(out, "\n")
}

// long is a history that has to be summarized.
func long(input *js.Object) *js.Object {
	messages, snapshots := []any{}, js.Obj()
	for i := range 24 {
		id := fmt.Sprintf("h%02d", i)
		messages = append(messages, js.Obj("id", id, "role", []string{"user", "assistant"}[i%2], "content", fmt.Sprintf("%d %s", i, strings.Repeat("words and words ", 40)),
			"createdAt", 1767323000000.0+float64(i), "updatedAt", 1767323000000.0+float64(i)))
		if i%2 == 1 {
			snapshots.Set(id, nil)
		}
	}
	context := at(input, "start.context.materialsJson.input")
	own, _ := js.AsArray(context.Get("messages"))
	context.Set("messages", append(messages, own...))
	at(input, "start.route.cardJson").Set("contextWindowTokens", 3000.0)
	at(input, "start").Set("compression", parse(`{"enabled":true,"summaryRoute":{"provider":"p","model":"small","cardJson":{"contextWindowTokens":100000}}}`))
	return input.Set("snapshots", snapshots)
}

func decision(kind, id string) string {
	return fmt.Sprintf(`{"decision":{"kind":%q,"toolMessageId":%q,"resolutionId":"r","reason":"because"}}`, kind, id)
}

func steer(id, text string) string {
	return fmt.Sprintf(`{"steer":{"id":%q,"text":%q,"sentAtMs":"1767323045000","timeZone":"Asia/Shanghai"}}`, id, text)
}

const read = `read c1 {"path":"a"}`

func TestTurns(t *testing.T) {
	const opening = "system: Be brief.\nuser: hi\n"
	summary := func(calls ...string) string {
		return `{"step":1,"kind":"summary","at":1767323050000,"calls":[` + strings.Join(calls, ",") + `]}`
	}
	for name, test := range map[string]struct {
		input  *js.Object
		places string
		// last is what the last request tells the model, or its end.
		last string
		end  string
	}{
		"an answer": {recording(round("a1", 0, says("hello"), "")), "0:0:turn:1", strings.TrimSpace(opening), "done"},
		"parallel tools": {
			recording(round("a1", 0, says("", read, `write c2 {}`), results(gives("c2", "t2", "second"), gives("c1", "t1", "first"))), round("a2", 2, says("done"), "")),
			"0:0:turn:1 1:2:turn:1", opening + "assistant:  +c1 +c2\ntool: first\ntool: second", "done",
		},
		"a retry": {
			recording(round("a1", 0, busy+","+busy+","+says("hello"), "")), "0:0:turn:1 1:0:turn:2 2:0:turn:3", strings.TrimSpace(opening), "done",
		},
		"a final error": {
			recording(round("a1", 0, `{"error":{"errorType":"InvalidProviderAPIKey","provider":"p"}}`, "")), "0:0:turn:1", strings.TrimSpace(opening), "error",
		},
		"messages sent meanwhile": {
			recording(round("a1", 0, says("", read), results(gives("c1", "t1", "x"))), round("a2", 2, says("done"), `"before":[`+steer("one", "one")+`,`+steer("two", "two")+`]`)),
			"0:0:turn:1 1:2:turn:1", opening + "assistant:  +c1\ntool: x\nuser: one\n\ntwo", "done",
		},
		"another model": {
			recording(round("a1", 0, says("", read), results(gives("c1", "t1", "x"))),
				round("a2", 2, says("done"), `"before":[{"switchModel":{"route":{"provider":"p","model":"n","cardJson":{"id":"n","contextWindowTokens":100000}}}}]`)),
			"0:0:turn:1 1:2:turn:1", opening + "assistant:  +c1\ntool: x", "done",
		},
		"tools of a later answer": {
			recording(round("a1", 0, says("", read), results(gives("c1", "t1", "x"))),
				round("a2", 2, says("", `write c2 {}`), results(`{"toolCallId":"c2","messageId":"t2","deferred":{"reason":"remote"}}`)),
				round("a3", 4, says("done"), `"before":[{"toolResult":{"dispatchId":"a2/0","content":"later","success":true}}]`)),
			"0:0:turn:1 1:2:turn:1 2:4:turn:1", opening + "assistant:  +c1\ntool: x\nassistant:  +c2\ntool: later", "done",
		},
		"an approval": {
			recording(round("a1", 0, says("may I?", `remove c1 {}`), results(gives("c1", "t1", "removed"))), round("a2", 3, says("done"), `"before":[`+decision("approve", "t1")+`]`)),
			"0:0:turn:1 1:3:turn:1", opening + "assistant: may I? +c1\ntool: removed", "done",
		},
		"a refusal": {
			recording(round("a1", 0, says("may I?", `remove c1 {}`), results(gives("c1", "t1", "User reject this tool calling with reason: because"))),
				round("a2", 2, says("done"), `"before":[`+decision("reject_continue", "t1")+`]`)),
			"0:0:turn:1 1:2:turn:1", opening + "assistant: may I? +c1\ntool: User reject this tool calling with reason: because", "done",
		},
		"a question that stays open": {
			recording(round("a1", 0, says("may I?", `remove c1 {}`), "")), "0:0:turn:1", strings.TrimSpace(opening), "waiting_for_human",
		},
		"a tool that answers later": {
			recording(round("a1", 0, says("", `write c1 {}`), results(`{"toolCallId":"c1","messageId":"t1","deferred":{"reason":"remote"}}`)),
				round("a2", 2, says("done"), `"before":[{"toolResult":{"dispatchId":"a1/0","content":"later","success":true}}]`)),
			"0:0:turn:1 1:2:turn:1", opening + "assistant:  +c1\ntool: later", "done",
		},
		"a tool that asks and goes on": {
			recording(round("a1", 0, says("", `write c1 {}`), results(`{"toolCallId":"c1","messageId":"t1","deferred":{"reason":"input"}}`, gives("c1", "t1", "blue it is"))),
				round("a2", 2, says("done"), `"before":[{"toolInput":{"dispatchId":"a1/0","answerJson":"\"blue\""}}]`)),
			"0:0:turn:1 1:2:turn:1", opening + "assistant:  +c1\ntool: blue it is", "done",
		},
		"a summary": {
			long(recording(summary(busy, says("they talked")), round("a1", 2, says("done"), ""))), "0:1:summary:1 1:1:summary:2 2:2:turn:1", "", "done",
		},
		"the last step": {
			func() *js.Object {
				input := recording(round("a1", 0, says("", read), results(gives("c1", "t1", "x"))), round("a2", 2, says("so far"), `"kind":"closing"`))
				at(input, "start").Set("limits", js.Obj("maxSteps", 2.0))
				return input
			}(), "0:0:turn:1 1:2:closing:1", "", "done",
		},
		"a tool that fails each time": {
			recording(round("a1", 0, says("", read, `write c2 {}`), results(
				`{"toolCallId":"c1","messageId":"t1","content":"no luck","pluginState":null,"error":{"kind":"retry","message":"busy"},"success":false}`, gives("c2", "t2", "x"))), round("a2", 2, says("done"), "")),
			"0:0:turn:1 1:2:turn:1", opening + "assistant:  +c1 +c2\ntool: no luck\ntool: x", "done",
		},
		"tools of a browser": {
			func() *js.Object {
				input := recording(round("a1", 0, says("", read, `write c2 {}`), results(gives("c2", "t2", "second"), gives("c1", "t1", "first"))), round("a2", 2, says("done"), ""))
				tools, _ := js.AsArray(at(input, "start.toolset").Get("tools"))
				js.AsObject(tools[0]).Set("executor", "client")
				return input
			}(), "0:0:turn:1 1:2:turn:1", opening + "assistant:  +c1 +c2\ntool: first\ntool: second", "done",
		},
		"two decisions at once": {
			recording(round("a1", 0, says("", `remove c1 {}`, `remove c2 {}`), results(gives("c2", "t2", "second"), gives("c1", "t1", "first"))),
				round("a2", 3, says("done"), `"before":[`+strings.ReplaceAll(decision("approve", "t1")+","+decision("approve", "t2"), `"resolutionId"`, `"batchSize":2,"resolutionId"`)+`]`)),
			"0:0:turn:1 1:3:turn:1", opening + "assistant:  +c1 +c2\ntool: first\ntool: second", "done",
		},
		"a tool nobody knows": {
			recording(round("a1", 0, says("", `nothing c1 {}`), results(`{"toolCallId":"c1","messageId":"t1"}`)), round("a2", 2, says("done"), "")),
			"0:0:turn:1 1:2:turn:1", "", "done",
		},
		"a stop": {
			recording(round("a1", 0, says("", read), results(gives("c1", "t1", "x"))), `{"step":2,"at":1767323050000,"before":[{"stop":{"reason":"user"}}]}`),
			"0:0:turn:1", strings.TrimSpace(opening), "interrupted",
		},
	} {
		t.Run(name, func(t *testing.T) {
			out := play(t, Config{}, test.input)[0]
			if out.turn.Get("status") != Replayed || strings.Contains(texts(out.turn.Get("warnings")), "iterations") {
				t.Fatalf("got %s", js.Stringify(out.turn))
			}
			if got := places(out.requests); got != test.places {
				t.Fatalf("got  %s\nwant %s", got, test.places)
			}
			if got := told(out.requests[len(out.requests)-1]); test.last != "" && got != test.last {
				t.Fatalf("got\n%s\nwant\n%s", got, test.last)
			}
			if got := at(out.turn, "end").Get("status"); got != test.end {
				t.Fatalf("ended as %v", got)
			}
		})
	}
}

// The answer of an earlier turn's question starts a turn of its own.
// What a person decided before they stopped the turn stays. An allowed call that
// did not start does not run any more.
func TestADecisionAndThenAStop(t *testing.T) {
	for kind, want := range map[string]string{
		"reject_continue": "rejected User reject this tool calling with reason: because",
		"approve":         "aborted Tool execution was aborted by user.",
	} {
		t.Run(kind, func(t *testing.T) {
			got := play(t, Config{}, recording(round("a1", 0, says("may I?", `remove c1 {}`), `"toolResults":[{"toolCallId":"c1","messageId":"t1"}]`), `{"at":1767323105000,"before":[`+decision(kind, "t1")+`,{"stop":{}}]}`))[0]
			rows, _ := js.AsArray(got.turn.Get("rows"))
			card := js.AsObject(rows[slices.IndexFunc(rows, func(row any) bool { return js.AsObject(row).Get("id") == "t1" })])
			if state := js.AsString(at(card, "plugin.intervention").Get("status")) + " " + js.AsString(card.Get("content")); state != want {
				t.Errorf("the card is %s\nwant %s", state, want)
			}
			if status := at(got.turn, "end").Get("status"); status != "interrupted" || len(got.requests) != 1 {
				t.Errorf("the turn is %v after %d requests", status, len(got.requests))
			}
		})
	}
}

func TestATurnThatBeginsWithADecision(t *testing.T) {
	input := recording(round("a2", 1, says("done"), ""))
	input.Set("toolResults", []any{parse(gives("c1", "t1", "removed"))}).Set("snapshots", js.Obj("a0", nil))
	call := js.Obj("id", "c1", "identifier", "files", "apiName", "remove", "arguments", "{}", "type", "builtin")
	context := at(input, "start.context.materialsJson.input")
	own, _ := js.AsArray(context.Get("messages"))
	context.Set("messages", append(slices.Clone(own),
		js.Obj("id", "a0", "role", "assistant", "content", "may I?", "parentId", "q", "tools", []any{call}, "createdAt", 1767323046000.0, "updatedAt", 1767323046000.0),
		js.Obj("id", "t1", "role", "tool", "content", "", "parentId", "a0", "tool_call_id", "c1", "plugin", call, "pluginIntervention", js.Obj("status", "pending"), "createdAt", 1767323047000.0, "updatedAt", 1767323047000.0)))
	at(input, "start").Delete("assistantMessageId").Set("cause", parse(`{"toolMessageId":"t1","decision":{"kind":"approve","resolutionId":"r"}}`))
	out := play(t, Config{}, input)[0]
	if out.turn.Get("status") != Replayed || !strings.HasSuffix(told(out.requests[0]), "tool: removed") {
		t.Fatalf("%s", out.text)
	}
}

func TestSummariesAreAskedForInBothWays(t *testing.T) {
	out := play(t, Config{}, long(recording(
		`{"step":1,"kind":"summary","at":1767323050000,"calls":[`+busy+`,`+says("they talked")+`]}`, round("a1", 2, says("done"), ""))))[0]
	first, second, last := told(out.requests[0]), told(out.requests[1]), string(js.Stringify(out.requests[2].Get("messages")))
	if !strings.Contains(first, "user: 0 words") || !strings.Contains(second, "<chat_history>") || !strings.Contains(last, "they talked") {
		t.Fatalf("first\n%s\nsecond\n%s\nlast\n%s", first, second, last)
	}
}

// Tools join in the order in which the calls that asked for them ended, not in
// the one in which they were made.
func TestResultsArriveInTheRecordedOrder(t *testing.T) {
	order := func(first, second string) string {
		input := recording(round("a1", 0, says("", `read c1 {}`, `write c2 {}`), results(first, second)), round("a2", 2, says("done"), ""))
		more := js.Obj()
		for _, name := range []string{"x", "y"} {
			more.Set(name, parse(`{"identifier":"`+name+`","type":"builtin","meta":{"title":"`+name+`"},"api":[{"name":"go","description":"Goes","parameters":{"type":"object","properties":{}}}]}`))
		}
		at(input, "start.context.materialsJson").Set("deferredManifests", more)
		out := play(t, Config{}, input)[0]
		if out.turn.Get("status") != Replayed {
			t.Fatal(out.text)
		}
		var names []string
		tools, _ := js.AsArray(out.requests[1].Get("tools"))
		for _, tool := range tools {
			names = append(names, js.AsString(at(js.AsObject(tool), "function").Get("name")))
		}
		return strings.Join(names, " ")
	}
	activates := func(call, id, tool string) string {
		return strings.Replace(gives(call, id, "ok"), `"pluginState":null`, `"pluginState":{"activatedTools":[{"identifier":"`+tool+`"}]}`, 1)
	}
	x, y := activates("c1", "t1", "x"), activates("c2", "t2", "y")
	if a, b := order(x, y), order(y, x); !strings.HasSuffix(a, "x____go y____go") || !strings.HasSuffix(b, "y____go x____go") {
		t.Fatalf("got %q and %q", a, b)
	}
}

// The recording names the ID that the model gave a call, also when the request
// has to tell two calls apart.
func TestTwoCallsWithOneID(t *testing.T) {
	out := play(t, Config{}, recording(round("a1", 0, says("", read), results(gives("c1", "t1", "x"))),
		round("a2", 2, says("", `write c1 {}`), results(gives("c1", "t2", "y"))), round("a3", 4, says("done"), "")))[0]
	if got := told(out.requests[2]); out.turn.Get("status") != Replayed || !strings.HasSuffix(got, "assistant:  +c1\ntool: x\nassistant:  +c1_2\ntool: y") {
		t.Fatal(got + "\n" + string(js.Stringify(out.turn)))
	}
}

func TestAnotherModelIsAsked(t *testing.T) {
	var payloads strings.Builder
	play(t, Config{Payloads: &payloads}, recording(round("a1", 0, says("", read), results(gives("c1", "t1", "x"))),
		round("a2", 2, says("done"), `"before":[{"switchModel":{"route":{"provider":"p","model":"n","cardJson":{"id":"n","contextWindowTokens":100000}}}}]`)))
	var models []string
	for line := range strings.Lines(payloads.String()) {
		models = append(models, js.AsString(at(parse(line), "payload").Get("model")))
	}
	if !slices.Equal(models, []string{"m", "n"}) {
		t.Fatalf("got %q", models)
	}
}

// A recording has the answers of a device like those of any other model.
func TestADeviceOfTheUserAnswered(t *testing.T) {
	calls := round("a1", 0, busy+","+says("", `read c1 {"path":"a"}`), results(gives("c1", "t1", "text")))
	estimated := strings.Replace(says("done"), `{"content"`, `{"usageEstimated":true,"content"`, 1)
	near := recording(calls, round("a2", 2, estimated, ""))
	far := near.Clone()
	far.Set("start", parse(string(js.Stringify(near.Get("start")))))
	at(far, "start.route").Set("relay", parse(`{"runtimeProvider":"ollama"}`))
	all := play(t, Config{}, near, far)
	for _, one := range all {
		if one.turn.Get("status") != "replayed" || at(one.turn, "end").Get("status") != "done" || len(one.requests) != 3 {
			t.Fatal(one.text)
		}
	}
	for i, request := range all[0].requests {
		if other := all[1].requests[i]; string(js.Stringify(request.Get("messages"))) != string(js.Stringify(other.Get("messages"))) {
			t.Errorf("request %d differs:\n%s\n%s", i, js.Stringify(request), js.Stringify(other))
		}
	}
	if strings.Contains(all[0].text, `"executionSite"`) || strings.Count(all[1].text, `"executionSite":"client"`) != 2 || strings.Count(all[1].text, `"usageEstimated":true`) != 1 {
		t.Error(all[1].text)
	}
}

// A pause before a retry only moves the clock.
func TestPausesTakeNoTime(t *testing.T) {
	began, calls := time.Now(), strings.Repeat(busy+",", 4)+says("x")
	input := recording(round("a1", 0, calls, ""))
	out := play(t, Config{}, input)[0]
	if out.turn.Get("status") != Replayed || len(out.requests) != 5 || time.Since(began) > 5*time.Second {
		t.Fatalf("%s took %s", js.Stringify(out.turn), time.Since(began))
	}
	read, err := parseInput(string(js.Stringify(input)), "")
	if err != nil {
		t.Fatal(err)
	}
	p := newPlayer(read, 1)
	before := p.now()
	<-p.after(time.Minute)
	if p.now().Sub(before) != time.Minute {
		t.Fatal("the clock stood still")
	}
}

func TestOtherFirstMessagesAreNoted(t *testing.T) {
	input := recording(round("a1", 0, says("x"), ""))
	at(input, "start.context").Set("firstMessagesJson", `[{"role":"user","content":"hi"}]`)
	out := play(t, Config{}, input)[0]
	if out.turn.Get("status") != Replayed || !strings.Contains(texts(out.turn.Get("warnings")), "firstMessagesJson") || !strings.HasPrefix(told(out.requests[0]), "system: ") {
		t.Fatal(out.text)
	}
}

// The conversion takes the plan off the messages, so it has to be in the record.
func TestAnActivationIsPlannedInTheMessages(t *testing.T) {
	input := recording(round("a1", 0, strings.ReplaceAll(says("", `read c1 {"identifiers":["x"]}`), "files____read", "lobe-activator____activateTools"),
		results(strings.Replace(gives("c1", "t1", "Activated x."), `"pluginState":null`, `"pluginState":{"activatedTools":[{"identifier":"x"}]}`, 1))), round("a2", 2, says("done"), ""))
	set := at(input, "start.toolset")
	tools, _ := js.AsArray(set.Get("tools"))
	set.Set("tools", append(slices.Clone(tools), parse(`{"identifier":"lobe-activator","source":"builtin","executor":"server","manifestJson":{"identifier":"lobe-activator","type":"builtin","meta":{"title":"Activator"},"api":[
		{"name":"activateTools","description":"Activates","parameters":{"type":"object","properties":{}}}]}}`)))
	set.Set("enabledIds", []any{"files", "lobe-activator"})
	at(input, "start.context.materialsJson").Set("deferredManifests", parse(`{"x":{"identifier":"x","type":"builtin","meta":{"title":"x"},"systemRole":"How to use x.","api":[
		{"name":"go","description":"Goes","parameters":{"type":"object","properties":{}}}]}}`))
	var payloads strings.Builder
	out := play(t, Config{Payloads: &payloads}, input)[0]
	if out.turn.Get("status") != Replayed || !strings.Contains(string(js.Stringify(out.requests[1].Get("messages"))), `"toolActivationPlan":{"results":[{"callId":"c1"`) {
		t.Fatal(out.text)
	}
	if !strings.Contains(payloads.String(), `"toolActivationContext":{"additions":[{`) {
		t.Fatal(payloads.String())
	}
}

// Several calls of one step can change the context. The host merges what they
// say, and the recording has its answer.
func TestChangesOfSeveralCallsAreMerged(t *testing.T) {
	changed := func(call, row, role string) string {
		return strings.Replace(gives(call, row, "x"), `"success":true`, `"success":true,"contextChanges":{"input":{"systemRole":"`+role+`"}}`, 1)
	}
	turn := func(more string) *js.Object {
		return recording(round("a1", 0, says("", read, `write c2 {}`), results(changed("c1", "t1", "One."), changed("c2", "t2", "Two."))+more), round("a2", 2, says("done"), ""))
	}
	got := play(t, Config{}, turn(`,"contextChanges":{"input":{"systemRole":"Both."}}`), turn(""))
	if status := got[0].turn.Get("status"); status != Replayed || len(got[0].requests) != 2 || !strings.HasPrefix(told(got[0].requests[1]), "system: Both.") {
		t.Errorf("got %s", js.Stringify(got[0].turn))
	}
	if missing := texts(got[1].turn.Get("missing")); missing != "iterations[0].contextChanges" {
		t.Errorf("missing %q", missing)
	}
}

func TestTheTimeIsTheRecordedOne(t *testing.T) {
	input := recording(round("a1", 0, says("", read), results(gives("c1", "t1", "x"))), round("a2", 2, says("done"), ""))
	at(input, "start.context.materialsJson.input").Set("systemRole", "It is {{time}}.")
	out := play(t, Config{}, input)[0]
	for i, want := range []string{"It is 3:04:05 AM.", "It is 3:06:05 AM."} {
		if got := told(out.requests[i]); !strings.HasPrefix(got, "system: "+want) {
			t.Fatalf("got %s", got)
		}
	}
}

func TestWhatDoesNotFitIsReported(t *testing.T) {
	one := func() *js.Object {
		return recording(round("a1", 0, says("", read), results(gives("c1", "t1", "x"))), round("a2", 2, says("done"), ""))
	}
	replace := func(old, next string) *js.Object {
		text := string(js.Stringify(one()))
		if !strings.Contains(text, old) {
			panic("no " + old)
		}
		return parse(strings.Replace(text, old, next, 1))
	}
	with := func(path, key string, value any) *js.Object {
		input := one()
		at(input, path).Set(key, value)
		return input
	}
	for name, test := range map[string]struct {
		input  *js.Object
		status string
		says   string
		places string
	}{
		"one answer too few":      {recording(round("a1", 0, says("", read), results(gives("c1", "t1", "x")))), Mismatch, "asks for another answer", "0:0:turn:1"},
		"one attempt too few":     {recording(round("a1", 0, busy, "")), Mismatch, "asks once more", "0:0:turn:1 1:0:turn:2"},
		"one attempt too many":    {recording(round("a1", 0, says("x")+","+says("y"), "")), Mismatch, "iterations[0].calls: 1 of 2", "0:0:turn:1"},
		"an iteration too many":   {recording(round("a1", 0, says("x"), ""), round("a2", 2, says("y"), "")), Mismatch, "iterations[1]", "0:0:turn:1"},
		"signals too many":        {recording(round("a1", 0, says("x"), ""), `{"at":1767323050000,"before":[{"stop":{}}]}`), Mismatch, "before its signals", "0:0:turn:1"},
		"a result too many":       {recording(round("a1", 0, says("x"), results(gives("c1", "t1", "x")))), Mismatch, "toolResults[0]", "0:0:turn:1"},
		"another kind of request": {recording(`{"step":0,"kind":"summary","at":1,"calls":[`+says("x")+`]}`, round("a1", 0, says("x"), "")), Mismatch, "summary", "0:0:turn:1"},
		"another refusal": {
			recording(round("a1", 0, says("", `nothing c1 {}`), results(gives("c1", "t1", "it ran"))), round("a2", 2, says("done"), "")), Mismatch, "other text", "0:0:turn:1 1:2:turn:1",
		},
		"a decision nobody waits for": {
			recording(round("a1", 0, says("may I?", `remove c1 {}`), results(gives("c1", "t1", "x"))), round("a2", 1, says("done"), "")), Mismatch, "waits", "0:0:turn:1",
		},
		"a call that waits on": {
			recording(round("a1", 0, says("", `write c1 {}`), results(`{"toolCallId":"c1","messageId":"t1","deferred":{"reason":"remote","nextCheckMs":"1"}}`)), round("a2", 2, says("done"), "")), Mismatch, "asks again", "0:0:turn:1",
		},
		"no result":             {replace(`"toolCallId":"c1"`, `"toolCallId":"c9"`), Missing, "c1", "0:0:turn:1"},
		"no row of the result":  {replace(`"messageId":"t1",`, ``), Missing, "messageId", "0:0:turn:1"},
		"no success":            {replace(`,"success":true`, ``), Missing, "success", "0:0:turn:1"},
		"no usage":              {replace(`,"usage":{"totalInputTokens":10,"totalOutputTokens":5,"totalTokens":15}`, ``), Missing, "usage", "0:0:turn:1"},
		"no time":               {replace(`"at":1767323165000,`, ``), Missing, "iterations[1].at", "0:0:turn:1"},
		"no row of the answer":  {replace(`"assistantMessageId":"a2",`, ``), Missing, "iterations[1].assistantMessageId", "0:0:turn:1"},
		"a blob that is gone":   {replace(`"content":"x"`, `"content":{"blob":"`+strings.Repeat("0", 64)+`"}`), Missing, "blob", "0:0:turn:1"},
		"an unknown snapshot":   {long(recording(round("a1", 0, says("x"), ""))).Set("snapshots", js.Obj()), Missing, "snapshots.h01", ""},
		"an image to be stored": {replace(`"content":"done"`, `"contentParts":[{"type":"image","image":"data:image/png;base64,AA=="}],"content":"done"`), Unsupported, "image", "0:0:turn:1 1:2:turn:1"},
		"an unknown field":      {with("start", "surprise", 1.0), Failed, "surprise", ""},
		"another kind":          {replace(`"step":0,`, `"step":0,"kind":"poem",`), Unsupported, "poem", ""},
		"a list of changes":     {replace(`"success":true`, `"success":true,"contextChanges":[1]`), Failed, "contextChanges", ""},
		"no answers":            {one().Delete("iterations"), Failed, "iterations", ""},
		"an old version":        {one().Set("v", 2.0), Failed, "version", ""},
	} {
		t.Run(name, func(t *testing.T) {
			out := play(t, Config{}, test.input)[0]
			said := texts(out.turn.Get("problems")) + texts(out.turn.Get("missing")) + js.AsString(at(out.turn, "error").Get("message"))
			if got := places(out.requests); out.turn.Get("status") != test.status || !strings.Contains(said, test.says) || got != test.places {
				t.Fatalf("got %s\n%s", got, js.Stringify(out.turn))
			}
		})
	}
}

// What does not fit is found by its place. Its value may be somebody's text.
func TestAFieldThatDoesNotFitIsNamed(t *testing.T) {
	for start, want := range map[string]string{
		`{"turnId":{"text":"private"}}`:                              "start.turnId",
		`{"turnId":"op","route":"private"}`:                          "start.route",
		`{"scope":{"topicId":"tpc","userId":["private"]}}`:           "start.scope.userId",
		`{"scope":{"surprise":"private"}}`:                           "start.scope.surprise",
		`{"fallbacks":[{"model":"m"},{"model":["private"]}]}`:        "start.fallbacks[1].model",
		`{"context":{"materialsJson":{"a":1},"rowsJson":"private"}}`: "start.context.rowsJson",
		`{"userMessageId":"private","context":{"materialsJson":17}}`: "start.context.materialsJson",
	} {
		err := decode(parse(start), &agentruntimev1.StartRequest{}, "start")
		if err == nil || err.Error() != want+" does not fit the contract" {
			t.Errorf("%s: %v", start, err)
		}
	}
}

// A text that was cut within an emoji ends with half a character.
func TestACutEmojiIsSentLikeLobeHubDoes(t *testing.T) {
	start := &agentruntimev1.StartRequest{}
	if err := decode(parse(`{"userMessageId":"cut \ud83d","features":["\ud83d\ud83d","\ud83d\ude00"],"context":{"materialsJson":{"a":"cut \ud83d"}}}`), start, "start"); err != nil {
		t.Fatal(err)
	}
	got := []string{start.UserMessageId, start.Features[0], start.Features[1], start.Context.MaterialsJson}
	if want := []string{"cut \uFFFD", "\uFFFD\uFFFD", "😀", `{"a":"cut \ud83d"}`}; !slices.Equal(got, want) {
		t.Fatalf("got %q", got)
	}
}

func TestACutEmojiOfAToolIsReadLikeLobeHubSendsIt(t *testing.T) {
	got, err := reader{}.result(parse(`{"toolCallId":"c","messageId":"m","success":true,"content":"cut \ud83d","pluginState":{"a":"cut \ud83d"}}`), "result")
	if err != nil {
		t.Fatal(err)
	}
	if want := "cut \uFFFD"; got.result.Content != want || *got.content != want || got.result.StateJson != `{"a":"cut \ud83d"}` {
		t.Fatalf("got %q, %q, %q", got.result.Content, *got.content, got.result.StateJson)
	}
}

// A line can hold a conversation, also when it is broken.
func TestABrokenLineIsNotQuoted(t *testing.T) {
	if _, err := parseInput(`{"start":{"userMessageId":private words}}`, ""); err == nil || strings.Contains(err.Error(), "private") {
		t.Fatal(err)
	}
}

// A recording can end before the turn did.
func TestAnInterruptedRecording(t *testing.T) {
	out := play(t, Config{}, recording(round("a1", 0, says("", read), results(gives("c1", "t1", "x")))).Set("interrupted", true))[0]
	if out.turn.Get("status") != Replayed || places(out.requests) != "0:0:turn:1" {
		t.Fatal(out.text)
	}
}

// The rows are compared with those of a database.
func TestTheRowsHaveTheOrderOfTheDatabase(t *testing.T) {
	gave := strings.Replace(gives("c1", "t1", "x"), `"pluginState":null`, `"pluginState":{"type":"a","id":{"bb":1,"a":2}}`, 1)
	out := play(t, Config{}, recording(round("a1", 0, says("", read), results(gave)), round("a2", 1, says("done"), "")))[0]
	if want := `"state":{"id":{"a":2,"bb":1},"type":"a"}`; out.turn.Get("status") != Replayed || !strings.Contains(string(js.Stringify(out.turn.Get("rows"))), want) {
		t.Fatal(out.text)
	}
}

func TestCredentialsAreRefused(t *testing.T) {
	const secret = "sk-something"
	for name, change := range map[string]func(*js.Object){
		"a sealed key": func(o *js.Object) { at(o, "start.route").Set("credential", js.Obj("sealed", secret)) },
		"options":      func(o *js.Object) { at(o, "start.route").Set("optionsJson", `{"apiKey":"`+secret+`"}`) },
		"fallbacks": func(o *js.Object) {
			at(o, "start").Set("fallbacks", []any{js.Obj("credential", js.Obj("providerRowId", secret))})
		},
		"a call": func(o *js.Object) {
			list, _ := js.AsArray(o.Get("iterations"))
			calls, _ := js.AsArray(js.AsObject(list[0]).Get("calls"))
			js.AsObject(calls[0]).Set("route", js.Obj("options", js.Obj("defaultHeaders", js.Obj("authorization", secret))))
		},
		"materials": func(o *js.Object) { at(o, "start.context.materialsJson").Set("toolRun", js.Obj("accessToken", secret)) },
		"a manifest": func(o *js.Object) {
			firstManifest(o).Set("mcpParams", js.Obj("headers", js.Obj("Authorization", secret)))
		},
		"a result that looks like a definition": func(o *js.Object) {
			at(o, "start.context.materialsJson").Set("toolRun", js.Obj("function", js.Obj("parameters", js.Obj("accessToken", secret))))
		},
		"options that look like a schema": func(o *js.Object) {
			at(o, "start.route").Set("options", js.Obj("function", js.Obj("parameters", js.Obj("apiKey", secret))))
		},
	} {
		t.Run(name, func(t *testing.T) {
			input := recording(round("a1", 0, says("x"), ""))
			change(input)
			out := play(t, Config{}, input)[0]
			if out.turn.Get("status") != Failed || !strings.Contains(out.text, "credential") || strings.Contains(out.text, secret) || len(out.requests) != 0 {
				t.Fatal(out.text)
			}
		})
	}
	// The schema of a tool may well speak of passwords, and show what one looks
	// like. The model gets all of it.
	input := recording(round("a1", 0, says("x"), ""))
	apis, _ := js.AsArray(firstManifest(input).Get("api"))
	schema := at(js.AsObject(apis[0]), "parameters")
	at(schema, "properties").Set("password", js.Obj("type", "string"))
	schema.Set("$defs", js.Obj("Request", js.Obj("example", js.Obj("request_headers", js.Obj("Authorization", "Bearer <token>")))))
	at(input, "start.toolset").Set("definitionsJson", []any{js.Obj("type", "function", "function", js.Obj("name", "files____read____builtin", "parameters", schema))})
	at(input, "start.context.materialsJson").Set("deferredManifests", js.Obj("a.server", js.Obj("identifier", "a.server", "meta", js.Obj(), "api", []any{js.Obj("name", "call", "description", "Calls", "parameters", schema)})))
	if out := play(t, Config{}, input)[0]; out.turn.Get("status") != Replayed {
		t.Fatal(out.text)
	}
}

func firstManifest(input *js.Object) *js.Object {
	tools, _ := js.AsArray(at(input, "start.toolset").Get("tools"))
	return at(js.AsObject(tools[0]), "manifestJson")
}

func TestTheSameInputGivesTheSameBytes(t *testing.T) {
	var inputs []*js.Object
	for i := range 12 {
		many := []string{}
		answers := []string{}
		for n := range 6 {
			many = append(many, fmt.Sprintf(`read c%d {"path":"%d"}`, n, n))
			answers = append(answers, gives(fmt.Sprintf("c%d", (n*5+i)%6), fmt.Sprintf("t%d", (n*5+i)%6), fmt.Sprintf("content %d", n)))
		}
		input := recording(round("a1", 0, busy+","+says("", many...), results(answers...)), round("a2", 2, says("done"), `"before":[`+steer("s", "more")+`]`))
		inputs = append(inputs, input.Set("op", fmt.Sprintf("op_%d", i)))
	}
	text := func(concurrency int) string {
		var out string
		for _, one := range play(t, Config{Config: request.Config{Concurrency: concurrency}}, inputs...) {
			if one.turn.Get("status") != Replayed {
				t.Fatal(one.text)
			}
			out += one.text
		}
		return out
	}
	if first := text(1); first != text(1) || first != text(6) {
		t.Fatal("the output differs")
	}
}

func TestOneBadLineDoesNotStopTheOthers(t *testing.T) {
	good := recording(round("a1", 0, says("x"), ""))
	var out bytes.Buffer
	counts, err := Run(context.Background(), Config{}, strings.NewReader("{broken\n\n"+string(js.Stringify(good))+"\n"), &out)
	if err != nil || counts.Turns[Failed] != 1 || counts.Turns[Replayed] != 1 {
		t.Fatalf("%v %v\n%s", counts, err, &out)
	}
	var last struct{ Line int }
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if err := json.Unmarshal([]byte(lines[len(lines)-1]), &last); err != nil || last.Line != 3 {
		t.Fatalf("%v %s", err, lines[len(lines)-1])
	}
}

// A recording names what the user selected. The engine is told what it became.
func TestAutoHasToNameItsModel(t *testing.T) {
	input := recording(round("a1", 0, says("done"), ""))
	at(input, "start.route").Set("provider", "lobehub").Set("model", "auto")
	got := play(t, Config{}, input)[0]
	if missing := texts(got.turn.Get("missing")); !strings.Contains(missing, "start.route.model") {
		t.Errorf("missing %q", missing)
	}
}
