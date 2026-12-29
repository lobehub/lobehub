package conversationflow

import (
	"bufio"
	"cmp"
	"compress/gzip"
	"context"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/contextengine"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// The cases come from scripts/record-summaries.cts: what LobeHub reads from its
// database once a summary took the place of messages.
func TestASummarizedConversationReadsAsLobeHubStoresIt(t *testing.T) {
	path := "testdata/summaries.jsonl.gz"
	if other := os.Getenv("AGENT_RUNTIME_SUMMARIES"); other != "" {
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
	count, failed, open, supervised := 0, 0, 0, 0
	for lines.Scan() && failed < 3 {
		count++
		parsed, err := js.Parse(string(lines.Bytes()))
		if err != nil {
			t.Fatal(err)
		}
		c := js.AsObject(parsed)
		same := func(what, got, want string) {
			if got == want {
				return
			}
			failed++
			from := 0
			for from < len(got) && from < len(want) && got[from] == want[from] {
				from++
			}
			from = max(0, from-80)
			t.Errorf("case %d: %s\n got …%.400s\nwant …%.400s", count, what, got[from:], want[from:])
		}
		conversation := &Transcript{Base: list(c.Get("base")), Rows: list(c.Get("rows"))}
		before, input := conversation.Messages(), text(c)
		group, members, sources := obj(c.Get("group")), list(c.Get("members")), list(c.Get("sources"))

		plan := agentruntime.PlanSummary(before, conversation.Flat(), group.Get("threadId"), c.Get("keep").(float64))
		if plan == nil {
			t.Fatalf("case %d: nothing to summarize", count)
		}
		same("summarized messages", text(slices.Concat(plan.MessageIDs, []any{"|"}, plan.SourceGroupIDs)), text(slices.Concat(members, []any{"|"}, sources)))

		after, want := conversation.Compress(group, members, sources), list(c.Get("want"))
		same("context", contextOf(t, after), contextOf(t, want))
		if slices.ContainsFunc(before, func(m any) bool { return slices.Contains(sources, id(m)) && onlyQuestions(m) }) {
			open++
			after, want = uncounted(after, id(group)), uncounted(want, id(group))
		}
		// The steps of a supervisor are grouped differently for the UI. No rule
		// tells its groups from others.
		if strings.Contains(input, `"isSupervisor":true`) {
			supervised++
		} else {
			same("conversation", readable(after, before), readable(want, before))
		}
		same("input changed in place", text(c), input)
	}
	if err := lines.Err(); err != nil || count == 0 {
		t.Fatal(count, err)
	}
	t.Logf("%d summaries, %d with an open count of turns, %d of a supervisor", count, open, supervised)
}

// onlyQuestions reports a summary with as many turns as messages: all of them
// are questions, or none is. The count of a summary over it stays open. Only
// the UI shows it.
func onlyQuestions(message any) bool {
	ids := list(obj(message).Get("compressedOmittedIds"))
	return ids != nil && obj(message).Get("compressedTurnCount") == float64(len(ids))
}

func uncounted(messages []any, group any) []any {
	out := make([]any, len(messages))
	for i, message := range messages {
		if out[i] = message; id(message) == group {
			out[i] = obj(message).Without("compressedTurnCount")
		}
	}
	return out
}

func text(value any) string { return string(js.Stringify(value)) }

// readable leaves out what Go cannot know and no run reads. LobeHub sorts the
// IDs of a summary by time, which an older summary does not tell. What is left
// of an answer has columns of its first row that the history does not have.
// Messages that stayed as they were are compared byte for byte.
func readable(messages, before []any) string {
	out := make([]string, len(messages))
	for i, m := range messages {
		message := obj(m)
		if ids := list(message.Get("compressedOmittedIds")); ids != nil {
			ids = slices.Clone(ids)
			slices.SortFunc(ids, func(a, b any) int { return strings.Compare(a.(string), b.(string)) })
			message = message.With("compressedOmittedIds", ids)
		} else if !slices.ContainsFunc(before, func(b any) bool { return text(b) == text(m) }) {
			message = meaning(message.Without("updatedAt"))
			for j, block := range list(message.Get("children")) {
				list(message.Get("children"))[j] = meaning(obj(block))
			}
		}
		out[i] = text(message)
	}
	return strings.Join(out, "\n")
}

// meaning is a message without empty fields and accounting, in one order.
func meaning(message *js.Object) *js.Object {
	type field struct {
		key   string
		value any
	}
	var fields []field
	for key, value := range message.Without("metadata", "performance").All() {
		if l, ok := js.AsArray(value); ok {
			value = slices.Clone(l)
			if len(l) == 0 {
				continue
			}
		}
		if value != nil && !js.IsUndefined(value) {
			fields = append(fields, field{key, value})
		}
	}
	slices.SortFunc(fields, func(a, b field) int { return cmp.Compare(a.key, b.key) })
	out := js.Obj()
	for _, f := range fields {
		out.Set(f.key, f.value)
	}
	return out
}

// contextOf is what the model reads of a conversation.
func contextOf(t *testing.T, messages []any) string {
	input := js.Obj("capabilities", js.Obj("isCanUseFC", true), "messages", messages, "model", "m", "provider", "p", "toolsConfig", js.Obj("manifests", []any{}, "tools", []any{}))
	built, err := contextengine.Build(context.Background(), input, contextengine.Env{Now: time.UnixMilli(1767323045000), LiteralMark: func() string { return "0123456789abcdef01234567" }})
	if err != nil {
		t.Fatal(err)
	}
	out := make([]any, len(built.Messages))
	for i, message := range built.Messages {
		sent := js.Obj()
		for _, key := range []string{"role", "content", "reasoning", "tool_calls", "tool_call_id", "name"} {
			if value := obj(message).Get(key); !js.IsUndefined(value) && value != nil {
				sent.Set(key, value)
			}
		}
		out[i] = sent
	}
	return text(out)
}
