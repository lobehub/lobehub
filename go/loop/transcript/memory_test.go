package transcript

import (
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
	added := parsed(t, `[{"id":"a1","role":"assistant"},{"id":"t1","role":"tool"}]`)
	rows := m.Rows(added)
	if got := shapes(rows); got != "user:q assistant:a0 assistant:a1 tool:t1 " {
		t.Fatal(got)
	}
	after := m.Compress(js.Obj("id", "g", "content", "they talked"), []any{"q", "a0"}, nil, rows)
	if got := shapes(after.Messages()); got != "compressedGroup:g assistant:a1 tool:t1 user:- " {
		t.Fatal(got)
	}
}
