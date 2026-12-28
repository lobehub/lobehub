package transcript

import (
	"bufio"
	"compress/gzip"
	"os"
	"slices"
	"testing"

	"github.com/lobehub/lobehub/go/agent/js"
)

// The cases come from loop/scripts/record-transcript.cts: parse() of LobeHub on random
// conversations.
func TestAConversationReadsAsLobeHubStoresIt(t *testing.T) {
	path := "testdata/transcript.jsonl.gz"
	if other := os.Getenv("AGENT_RUNTIME_VECTORS"); other != "" {
		path = other
	}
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
	count, failed := 0, 0
	for lines.Scan() && failed < 3 {
		count++
		parsed, err := js.Parse(string(lines.Bytes()))
		if err != nil {
			t.Fatal(err)
		}
		c := js.AsObject(parsed)
		conversation := &Transcript{Base: list(c.Get("base"))}
		before := string(js.Stringify(conversation.Base))
		if change := obj(c.Get("change")); change != nil {
			conversation.Settle(change.Get("id").(string), obj(change.Get("change")))
		}
		for _, row := range list(c.Get("rows")) {
			conversation.Put(obj(row))
		}
		if got, want := string(js.Stringify(conversation.Messages())), string(js.Stringify(c.Get("want"))); got != want {
			failed++
			from := 0
			for from < len(got) && from < len(want) && got[from] == want[from] {
				from++
			}
			from = max(0, from-80)
			t.Errorf("case %d\n got …%.400s\nwant …%.400s", count, got[from:], want[from:])
		}
		if after := string(js.Stringify(list(c.Get("base")))); after != before {
			t.Errorf("case %d changed the history in place", count)
		}
		flat, stored := conversation.Flat(), list(c.Get("stored"))
		if len(flat) != len(stored) {
			t.Fatalf("case %d: %d rows, want %d", count, len(flat), len(stored))
		}
		for i := range flat {
			for _, key := range []string{"id", "role", "parentId", "tool_call_id", "content", "model", "provider"} {
				got, want := string(js.Stringify(obj(flat[i]).Get(key))), string(js.Stringify(obj(stored[i]).Get(key)))
				if key == "content" && want == "null" {
					want = `""`
				}
				if got != want && !(key == "content" && got == "null") {
					failed++
					t.Errorf("case %d row %d: %s is %s, want %s", count, i, key, got, want)
				}
			}
		}
	}
	if err := lines.Err(); err != nil || count == 0 {
		t.Fatal(count, err)
	}
}

// A summary takes over what somebody else said like any other message.
func TestSummariesCoverWhatOthersSaid(t *testing.T) {
	read := func(text string) *js.Object {
		value, err := js.Parse(text)
		if err != nil {
			t.Fatal(err)
		}
		return obj(value)
	}
	conversation := &Transcript{Base: []any{read(`{"id":"q","role":"user","content":"hi"}`)}}
	conversation.Put(read(`{"id":"a1","role":"assistant","content":"","parentId":"q","tools":[{"id":"c1"}]}`))
	conversation.Put(read(`{"id":"t1","role":"tool","content":"spoke","parentId":"a1","tool_call_id":"c1"}`))
	conversation.Put(Join(read(`{"id":"m1","role":"assistantGroup","content":"","agentId":"helper","parentId":"a1","children":[
		{"id":"m1","content":"","tools":[{"id":"c2","result":{"id":"t2","content":"x"},"result_msg_id":"t2"}]},{"id":"m2","content":"42"}]}`)))
	conversation.Put(read(`{"id":"a2","role":"assistant","content":"done","parentId":"t1"}`))
	ids := func(messages []any) (out string) {
		for _, m := range messages {
			out += js.AsString(id(m)) + " "
		}
		return out
	}
	if got := ids(conversation.Messages()); got != "q a1 m1 " {
		t.Fatal(got)
	}
	// Of two that spoke side by side, the one that began first comes first.
	for _, m := range []string{`{"id":"m4","createdAt":1767323000200}`, `{"id":"m3","createdAt":1767323000100}`} {
		both := &Transcript{Base: conversation.Base, Rows: slices.Clone(conversation.Rows[:2])}
		both.Put(Join(read(m)))
		both.Put(Join(read(`{"id":"m5","createdAt":1767323000150}`)))
		if got, want := ids(both.Messages()), map[string]string{"m4": "q a1 m5 m4 ", "m3": "q a1 m3 m5 "}[js.AsString(read(m).Get("id"))]; got != want {
			t.Fatal(got, want)
		}
	}
	if got := ids(conversation.Flat()); got != "q a1 t1 m1 t2 m2 a2 " {
		t.Fatal(got)
	}
	group := js.Obj("id", "g", "content", "summary")
	if got := ids(conversation.Compress(group, []any{"q", "a1", "t1", "m1", "t2", "m2"}, nil)); got != "g a2 " {
		t.Fatal(got)
	}
	if got := ids(conversation.Compress(group, []any{"q", "a1", "t1"}, nil)); got != "g a2 m1 " {
		t.Fatal(got)
	}
}
