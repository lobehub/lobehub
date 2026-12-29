package transcript

import (
	"bufio"
	"compress/gzip"
	"iter"
	"os"
	"slices"
	"testing"

	"github.com/lobehub/lobehub/go/agent/js"
)

func parsed(t *testing.T, text string) []any {
	t.Helper()
	value, err := js.Parse(text)
	if err != nil {
		t.Fatal(err)
	}
	return list(value)
}

// recorded are the lines of a file that a script in loop/scripts wrote.
func recorded(t *testing.T, path string) iter.Seq[any] {
	t.Helper()
	return func(yield func(any) bool) {
		file, err := os.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		defer file.Close()
		unzipped, err := gzip.NewReader(file)
		if err != nil {
			t.Fatal(err)
		}
		lines := bufio.NewScanner(unzipped)
		lines.Buffer(nil, 64<<20)
		for lines.Scan() {
			value, err := js.Parse(string(lines.Bytes()))
			if err != nil {
				t.Fatal(err)
			}
			if !yield(value) {
				return
			}
		}
		if err := lines.Err(); err != nil {
			t.Fatal(err)
		}
	}
}

func shapes(messages []any) (out string) {
	for _, m := range messages {
		out += js.ToString(obj(m).Get("role")) + ":" + js.ToString(js.Coalesce(id(m), "-")) + " "
	}
	return out
}

// The answers of an agent with their tools are one message, and those of
// another agent start a new one.
func TestAnswersOfTwoAgentsStayApart(t *testing.T) {
	const history = `[{"id":"q","role":"user","content":"hi"},
		{"id":"a1","role":"assistant","agentId":"one","parentId":"q","content":"","tools":[{"id":"c1"}]},
		{"id":"t1","role":"tool","parentId":"a1","tool_call_id":"c1","content":"x"}]`
	for agent, want := range map[string]string{"one": "user:q assistantGroup:a1 ", "two": "user:q assistantGroup:a1 assistant:a2 "} {
		next := parsed(t, `[{"id":"a2","role":"assistant","agentId":"`+agent+`","parentId":"t1","content":"done"}]`)
		if got := shapes((&Transcript{Base: Group(parsed(t, history)), Rows: next}).Messages()); got != want {
			t.Errorf("%s: %s", agent, got)
		}
	}
}

// The result of an approved call goes on with the answer that asked for it.
// Results name no agent, so only the next answer can be one of another agent.
func TestAResultGoesOnWithTheAnswerThatAskedForIt(t *testing.T) {
	const history = `[{"id":"q","role":"user","content":"hi"},
		{"id":"a1","role":"assistant","agentId":"one","parentId":"q","content":"","tools":[{"id":"c1"},{"id":"c2"}]},
		{"id":"t1","role":"tool","parentId":"a1","tool_call_id":"c1","content":"x"}]`
	const result = `{"id":"t2","role":"tool","parentId":"a1","tool_call_id":"c2","content":"y"}`
	for next, want := range map[string]string{
		"": "user:q assistantGroup:a1 ",
		`,{"id":"a2","role":"assistant","agentId":"one","parentId":"t2","content":"done"}`: "user:q assistantGroup:a1 ",
		`,{"id":"a2","role":"assistant","agentId":"two","parentId":"t2","content":"done"}`: "user:q assistantGroup:a1 assistant:a2 ",
	} {
		messages := (&Transcript{Base: Group(parsed(t, history)), Rows: parsed(t, "["+result+next+"]")}).Messages()
		if got := shapes(messages); got != want {
			t.Errorf("%q: %s", next, got)
			continue
		}
		asked := list(obj(list(obj(messages[1]).Get("children"))[0]).Get("tools"))[1]
		if got := obj(obj(asked).Get("result")).Get("content"); got != "y" {
			t.Errorf("%q: the result is %v", next, got)
		}
	}
}

func TestMemoryOfAConversation(t *testing.T) {
	m := &Memory{History: parsed(t, `[{"id":"q","role":"user"},{"id":"a0","role":"assistant"},{"role":"user","content":"Speak."}]`)}
	if !Unstored(m.History) || Unstored(Rows(m.History)) {
		t.Fatal(shapes(m.History))
	}
	m.Put(js.Obj("id", "a1", "role", "assistant", "content", "one"))
	m.Put(js.Obj("id", "t1", "role", "tool"))
	if at := m.Put(js.Obj("id", "a1", "role", "assistant", "content", "two")); at != 0 || m.Find("a1").Get("content") != "two" || m.Find("gone") != nil {
		t.Fatal(at, shapes(m.Added))
	}
	if got := shapes(m.Messages()); got != "user:q assistant:a0 user:- assistant:a1 tool:t1 " {
		t.Fatal(got)
	}
	rows := parsed(t, `[{"id":"q","role":"user"},{"id":"a0","role":"assistant"},{"id":"a1","role":"assistant"},{"id":"t1","role":"tool"}]`)
	after := m.Compress(js.Obj("id", "g", "content", "they talked"), []any{"q", "a0"}, nil, rows)
	if got := shapes(after.History) + "| " + shapes(after.Added); got != "compressedGroup:g user:- | assistant:a1 tool:t1 " {
		t.Fatal(got)
	}
	// What joined follows the last message of the turn, also when the results were
	// stored in another order.
	m.Put(js.Obj("id", "t2", "role", "tool"))
	rows = append(rows[:3], parsed(t, `[{"id":"t2","role":"tool"},{"id":"t1","role":"tool"},{"id":"u","role":"user","metadata":{"steer":true,"steerOperationId":"op"}}]`)...)
	if got := shapes(m.Merge(rows, Run{ID: "op"}).Added); got != "assistant:a1 tool:t1 tool:t2 user:u " {
		t.Fatal(got)
	}
	if got := shapes(after.Without("t1").Messages()); got != "compressedGroup:g user:- assistant:a1 " {
		t.Fatal(got)
	}
}

// LobeHub itself recorded what these calls return.
func TestMemoryIsWhatLobeHubMakesOfIt(t *testing.T) {
	counts := map[string]int{}
	failed := 0
	for line := range recorded(t, "testdata/memory.jsonl.gz") {
		record := obj(line)
		args, name := list(record.Get("args")), js.AsString(record.Get("helper"))
		counts[name]++
		before := string(js.Stringify(args))
		m := (&Memory{History: list(args[0])}).with(list(args[0]))
		var got any
		switch name {
		case "merge":
			got = m.Merge(list(args[1]), Run{ID: js.AsString(args[2]), Answer: js.AsString(args[3])}).Messages()
		case "compress":
			ids, rows := []any{}, Rows(list(args[0]))
			if theirs := list(args[3]); m.Shares(theirs) {
				covers := []any{}
				for _, row := range rows {
					if slices.Contains(theirs, Member(row)) {
						covers = append(covers, id(row))
					}
				}
				m = m.Compress(js.Obj("id", "other"), covers, covers, rows)
			}
			for _, message := range m.Compress(js.Obj("id", "summary"), list(args[1]), list(args[2]), rows).Messages() {
				ids = append(ids, js.Coalesce(id(message), nil))
			}
			got = ids
		default:
			t.Fatalf("unknown helper %s", name)
		}
		if a, b := string(js.Stringify(got)), string(js.Stringify(record.Get("out"))); a != b && failed < 5 {
			failed++
			t.Errorf("%s of %s\ngot  %s\nwant %s", name, before, a, b)
		}
		if string(js.Stringify(args)) != before {
			t.Errorf("%s changed its arguments", name)
		}
	}
	if len(counts) != 2 || counts["merge"] < 1000 {
		t.Error(counts)
	}
}
