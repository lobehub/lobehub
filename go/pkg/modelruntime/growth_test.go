package modelruntime

import (
	"runtime"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// allocated is how many bytes f takes from the heap, garbage included.
func allocated(f func()) uint64 {
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	f()
	runtime.ReadMemStats(&after)
	return after.TotalAlloc - before.TotalAlloc
}

// What an answer costs must follow from its length, not from its length times
// the number of events.
func TestLongAnswersAreNotCopiedWithEveryEvent(t *testing.T) {
	const events = 16_000
	call := func(piece string) any {
		return []any{js.Obj("function", js.Obj("arguments", piece), "index", 0.0)}
	}
	for name, one := range map[string]struct {
		event Event
		got   func(c *Completion) string
	}{
		"text":           {Event{Type: "text", Data: "12345678"}, func(c *Completion) string { return c.Content }},
		"reasoning":      {Event{Type: "reasoning", Data: "12345678"}, func(c *Completion) string { return c.Thinking }},
		"content_part":   {Event{Type: "content_part", Data: js.Obj("content", "12345678")}, func(c *Completion) string { return c.ContentParts[0].Text }},
		"reasoning_part": {Event{Type: "reasoning_part", Data: js.Obj("content", "12345678")}, func(c *Completion) string { return c.ReasoningParts[0].Text }},
		"tool_calls": {Event{Type: "tool_calls", Data: call("12345678")}, func(c *Completion) string {
			return js.AsString(js.AsObject(c.ToolCalls[0].Get("function")).Get("arguments"))
		}},
	} {
		c := &Completion{}
		if name == "tool_calls" {
			c.add(Event{Type: name, Data: []any{js.Obj("function", js.Obj("arguments", "", "name", "write"), "id", "a", "index", 0.0, "type", "function")}})
		}
		used := allocated(func() {
			for range events {
				c.add(one.event)
			}
		})
		if one.got(c) != strings.Repeat("12345678", events) {
			t.Errorf("%s: the answer has %d bytes", name, len(one.got(c)))
		}
		if used > 64<<20 {
			t.Errorf("%s: %d MiB were allocated for an answer of %d KiB", name, used>>20, events*8>>10)
		}
	}
}

// Text goes to the part it belongs to, and calls do not take arguments from
// each other.
func TestGrowingPartsStayApart(t *testing.T) {
	c := &Completion{}
	for _, event := range []Event{
		{Type: "content_part", Data: js.Obj("content", "a")},
		{Type: "content_part", Data: js.Obj("content", "b")},
		{Type: "base64_image", Data: js.Obj("image", js.Obj("data", ""))},
		{Type: "content_part", Data: js.Obj("content", "c")},
		{Type: "content_part", Data: js.Obj("content", "PNG", "partType", "image")},
		{Type: "content_part", Data: js.Obj("content", "d")},
		{Type: "text", Data: "e"},
	} {
		c.add(event)
	}
	if got := js.Stringify(js.Obj("content", c.Content, "text", c.text)); string(got) != `{"content":"abcde","text":"e"}` {
		t.Errorf("%s", got)
	}
	if len(c.ContentParts) != 4 || c.ContentParts[0].Text != "ab" || c.ContentParts[1].Text != "c" || c.ContentParts[3].Text != "d" {
		t.Errorf("%+v", c.ContentParts)
	}
	var calls ToolCalls
	add := func(index float64, id, more string) []*js.Object {
		call := js.Obj("function", js.Obj("arguments", more, "name", "n"), "index", index, "type", "function")
		if id != "" {
			call.Set("id", id)
		}
		return calls.Add([]any{call})
	}
	add(0, "a", "1")
	add(0, "", "2")
	before := add(1, "b", "x")
	add(0, "", "3")
	add(-2, "z", "first") // splice counts from the end
	add(1, "", "4")
	after := add(2, "", "y")
	if got := string(js.Stringify(objects(before))); !strings.Contains(got, `"12"`) || !strings.Contains(got, `"x"`) {
		t.Errorf("calls that were returned changed: %s", got)
	}
	var arguments []string
	for _, call := range after {
		arguments = append(arguments, js.AsString(js.AsObject(call.Get("function")).Get("arguments")))
	}
	if got := strings.Join(arguments, " "); got != "first 1234 xy" {
		t.Errorf("%s", got)
	}
}
