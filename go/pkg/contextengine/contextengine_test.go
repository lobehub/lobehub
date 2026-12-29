package contextengine

import (
	"bufio"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// The files hold requests LobeHub's own code built. scripts/record-contexts.sh
// writes them. AGENT_RUNTIME_CONTEXTS names a larger set to compare instead.

func records(t *testing.T, name, variable string) func(func(object)) {
	t.Helper()
	path := "testdata/" + name + ".jsonl.gz"
	if other := os.Getenv(variable); other != "" {
		path = other
	}
	return func(yield func(object)) {
		file, err := os.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		defer file.Close()
		var source io.Reader = file
		if strings.HasSuffix(path, ".gz") {
			if source, err = gzip.NewReader(file); err != nil {
				t.Fatal(err)
			}
		}
		var previous object
		lines := bufio.NewScanner(source)
		lines.Buffer(nil, 1<<30)
		for lines.Scan() {
			value, err := js.Parse(lines.Text())
			if err != nil {
				t.Fatal(err)
			}
			record := obj(value)
			if input := obj(record.Get("input")); input != nil {
				// A line leaves out what the line before it has too.
				for _, key := range list(record.Get("same")) {
					input.Set(text(key), previous.Get(text(key)))
				}
				kept, _ := number(record.Get("keptMessages"))
				input.Set("messages", slices.Concat(list(previous.Get("messages"))[:int(kept)], list(input.Get("messages"))))
				previous = input
			}
			yield(record)
		}
		if err := lines.Err(); err != nil {
			t.Fatal(err)
		}
	}
}

func shortDigest(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])[:12]
}

func recordedEnv(record object, asked, named, lost *[]any) Env {
	now, _ := number(record.Get("now"))
	revoked := setOf(list(record.Get("revoked")))
	mark := strings.Trim(js.AsString(record.Get("mark")), literalMarkOpen+literalMarkClose)
	env := Env{
		Now:         time.UnixMilli(int64(now)),
		LiteralMark: func() string { return mark },
		ValidateSources: func(_ context.Context, ids []string) ([]string, error) {
			*asked = append(*asked, strs(ids))
			return slices.DeleteFunc(slices.Clone(ids), func(id string) bool { return !revoked.has[id] }), nil
		},
		ToolNameMaxLength: 64,
	}
	if deleted, tells := js.AsArray(record.Get("deleted")); tells {
		env.FindDeletedSources = func(_ context.Context, ids []string) ([]string, error) {
			*lost = append(*lost, strs(ids))
			return slices.DeleteFunc(slices.Clone(ids), func(id string) bool { return !slices.Contains(deleted, any(id)) }), nil
		}
	}
	if held := obj(record.Get("held")); held != nil {
		env.FindHeldDocuments = func(_ context.Context, ids []string) (*js.Object, error) {
			*named = append(*named, strs(ids))
			found := js.Obj()
			for id, bindings := range held.All() {
				if slices.Contains(ids, id) {
					found.Set(id, bindings)
				}
			}
			return found, nil
		}
	}
	return env
}

func TestBuildMatchesLobeHub(t *testing.T) {
	count, failed := 0, 0
	records(t, "contexts", "AGENT_RUNTIME_CONTEXTS")(func(record object) {
		if record.Has("helper") {
			return
		}
		count++
		if !t.Run(text(record.Get("name")), func(t *testing.T) { compareBuild(t, record) }) {
			failed++
		}
	})
	if count == 0 {
		t.Fatal("no records")
	}
	t.Logf("%d of %d requests differ", failed, count)
}

func compareBuild(t *testing.T, record object) {
	input := obj(record.Get("input"))
	before := string(js.Stringify(input))
	asked, named, lost := []any{}, []any{}, []any{}
	trace, step, last := list(record.Get("trace")), 0, ""
	out, err := build(context.Background(), input, recordedEnv(record, &asked, &named, &lost), func(name string, s *state) {
		after := string(js.Stringify([]any{s.messages, s.metadata}))
		if after == last {
			return
		}
		last = after
		if step >= len(trace) {
			t.Fatalf("stage %s changed something, TypeScript stopped before", name)
		}
		entry := list(trace[step])
		step++
		want := js.AsString(entry[1])
		if len(want) == 12 {
			after = shortDigest(after)
		}
		if name != entry[0] || after != want {
			t.Fatalf("change %d by %s differs, TypeScript has %s\n%s", step, name, entry[0], difference(after, want))
		}
	})
	if string(js.Stringify(input)) != before {
		t.Error("the input was changed")
	}
	compare := func(what string, got, want any) {
		if a, b := string(js.Stringify(got)), string(js.Stringify(want)); a != b {
			t.Errorf("%s\n%s", what, difference(a, b))
		}
	}
	compare("validated sources", asked, record.Get("asked"))
	compare("ids tools named", named, record.Get("named"))
	compare("sources that may be deleted", lost, record.Get("lost"))
	if want, failed := isString(record.Get("error")); failed {
		if err == nil {
			t.Fatalf("no error, TypeScript failed with %s", want)
		}
		if err.Error() != want {
			t.Errorf("error %q, want %q", err, want)
		}
		return
	}
	if err != nil {
		t.Fatal(err)
	}
	if step != len(trace) {
		t.Fatalf("change %s is missing", list(trace[step])[0])
	}
	if got := string(js.Stringify([]any{out.Messages, out.Metadata})); last != "" && got != last {
		t.Error("the result is not what the last stage returned")
	}
	if snapshot := obj(out.Metadata.Get("contextReplaySnapshot")); snapshot != out.Snapshot {
		t.Error("another snapshot than the metadata has")
	}
	var reset any = js.Undefined
	if r := out.Reset; r != nil {
		reset = js.Obj("invalidatedSnapshots", float64(r.InvalidatedSnapshots), "keptMessages", float64(r.KeptMessages), "requested", r.Requested,
			"revokedSourceIds", strs(r.RevokedSourceIDs), "totalMessages", float64(r.TotalMessages))
	}
	compare("reset", []any{reset}, []any{record.Get("reset")})
	if recorded := obj(record.Get("activation")); recorded != nil {
		run := Activations{list(recorded.Get("steps")), list(recorded.Get("initial"))}
		var got any
		activated, err := ToolActivationContext(context.Background(), input, recordedEnv(record, &asked, &named, &lost), run, out.Messages)
		if err != nil {
			got = err.Error()
		} else if activated != nil {
			got = activated
		}
		compare("activated tools", got, recorded.Get("out"))
	}
}

// The vectors of pkg/js have the decision of LobeHub's load rules.
func TestLoadRulesMatchLobeHub(t *testing.T) {
	path := "../js/testdata/js.jsonl"
	if other := os.Getenv("AGENT_RUNTIME_JS_VECTORS"); other != "" {
		path = other
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	matched, count := 0, 0
	for line := range strings.Lines(string(data)) {
		value, err := js.Parse(line)
		if err != nil {
			t.Fatal(err)
		}
		vector := obj(value)
		if vector.Get("kind") != "regexp" {
			continue
		}
		args := list(vector.Get("input"))
		got, want := loadRuleMatches(text(args[0]), text(args[1])), obj(vector.Get("output")).Get("estimate") == true
		if count++; got {
			matched++
		}
		if got != want {
			t.Errorf("%q against %q is %v", args[0], args[1], got)
		}
	}
	if matched == 0 || matched == count {
		t.Errorf("%d of %d match", matched, count)
	}
}

// Requests of one turn share their input, and a worker runs many turns.
func TestBuildRunsConcurrently(t *testing.T) {
	var wait sync.WaitGroup
	count := 0
	records(t, "contexts", "")(func(record object) {
		if count++; count > 40 || !record.Has("input") || record.Has("error") {
			return
		}
		var results [4]string
		for i := range results {
			wait.Go(func() {
				var asked, named, lost []any
				out, err := Build(context.Background(), obj(record.Get("input")), recordedEnv(record, &asked, &named, &lost))
				if err != nil {
					t.Error(err)
				}
				results[i] = string(js.Stringify(out.Messages))
			})
		}
		wait.Wait()
		if results[0] != results[1] || results[0] != results[2] || results[0] != results[3] {
			t.Errorf("%s has different results", text(record.Get("name")))
		}
	})
}

func TestBuildReportsFailures(t *testing.T) {
	env := Env{Now: time.UnixMilli(0), LiteralMark: func() string { return strings.Repeat("0", 24) }}
	message := js.Obj("id", "msg_1", "role", "user", "content", "hi")
	broken := errors.New("no database")
	env.ValidateSources = func(context.Context, []string) ([]string, error) { return nil, broken }
	replayed := js.Obj("model", "m", "provider", "openai", "messages", []any{message},
		"initialContext", js.Obj("projectContext", js.Obj("contextPrompt", "x")),
		"contextReplay", js.Obj("invocationId", "inv_1", "actorId", "agt_1", "sourceIdsByProvider", js.Obj("ProjectContextInjector", []any{"project:p1"})))
	if _, err := Build(context.Background(), replayed, env); !errors.Is(err, broken) {
		t.Errorf("a failed source check returned %v", err)
	}
	if _, err := Build(context.Background(), js.Obj("messages", []any{nil}), Env{}); err == nil {
		t.Error("an input without what the engine needs was accepted")
	}
}

func TestHelpersMatchLobeHub(t *testing.T) {
	counts, failed := map[string]int{}, 0
	records(t, "contexts", "AGENT_RUNTIME_CONTEXTS")(func(record object) {
		if !record.Has("helper") {
			return
		}
		name, args := text(record.Get("helper")), list(record.Get("args"))
		counts[name]++
		before := string(js.Stringify(args))
		var got any
		switch name {
		case "stripReasoning":
			got = StripReasoning(list(args[0]))
		case "injectTodos":
			step, _ := number(args[1])
			got = InjectTodos(list(args[0]), int(step))
		case "progressReminder":
			given := obj(args[0])
			now, _ := number(given.Get("now"))
			if reminder := ProgressReminder(obj(given.Get("manifest")), list(given.Get("messages")), now, given.Get("startedAt")); reminder != nil {
				got = reminder
			}
		case "messageIds":
			got = strs(ReplayMessageIDs(list(args[0])))
		case "withReplays":
			got = WithReplays(list(args[0]), obj(args[1]))
		case "slice":
			sliced, err := SliceMessages(list(args[0]), args[1] == true, args[2])
			if got = sliced; err != nil {
				got = js.Obj("error", err.Error())
			}
		case "skillRoutes":
			routes := []any{}
			for _, route := range skillRoutes(text(args[0])) {
				routes = append(routes, []any{route.method, route.url, route.detail})
			}
			got = routes
		case "documents":
			got = combineDocuments(list(args[0]), toMillis(args[1]), checkedDocuments(args))
		case "documentChanges":
			got = documentChanges(list(args[0]))
		case "modelParams":
			got = ModelParams(obj(args[0]), obj(args[1]))
		default:
			t.Fatalf("unknown helper %s", name)
		}
		if a, b := string(js.Stringify(got)), string(js.Stringify(record.Get("out"))); a != b && failed < 10 {
			failed++
			t.Errorf("%s %s\n%s", name, js.AsString(record.Get("name")), difference(a, b))
		}
		if string(js.Stringify(args)) != before {
			t.Errorf("%s changed its arguments", name)
		}
	})
	if len(counts) < 9 {
		t.Errorf("only %v", counts)
	}
	t.Log(counts)
}

func checkedDocuments(args []any) injectable {
	if len(args) < 3 {
		return nil
	}
	ids, checked := js.AsArray(args[2])
	if !checked {
		return nil
	}
	refs := injectable{}
	for _, id := range ids {
		refs[text(id)] = true
	}
	return refs
}

// difference shows both texts around the first byte that differs.
func difference(got, want string) string {
	at := 0
	for at < len(got) && at < len(want) && got[at] == want[at] {
		at++
	}
	around := func(s string) string {
		return s[max(0, min(at, len(s))-200):min(len(s), at+200)]
	}
	return "got  " + around(got) + "\nwant " + around(want)
}
