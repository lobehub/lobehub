// Package bothengines holds a few cases that the agent engine in TypeScript and
// this one both have to pass. The test in TypeScript reads the same files, in
// apps/server/src/modules/AgentRuntime/__tests__/bothEngines. They stand for
// each kind of rule and do not replace the tests next to the code.
package bothengines

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/contextengine"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelbank"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

const directory = "../../../../apps/server/src/modules/AgentRuntime/__tests__/bothEngines"

var clock = time.Date(2026, 3, 4, 5, 6, 7, 89e6, time.UTC)

func list(value any) []any {
	items, _ := js.AsArray(value)
	return items
}

func approval(t *testing.T, in *js.Object) any {
	identifier, api, _ := strings.Cut(js.AsString(in.Get("call")), "/")
	call := js.Obj("identifier", identifier, "apiName", api, "arguments", string(js.Stringify(in.Get("arguments"))))
	manifests := js.Obj(identifier, js.Obj("api", []any{js.Obj("name", api, "humanIntervention", in.Get("rule"))}))
	decision, err := agentruntime.CheckApproval(call, manifests, &agentruntime.Policy{Intervention: js.AsObject(in.Get("user"))})
	if err != nil {
		t.Fatal(err)
	}
	return map[agentruntime.Verdict]string{agentruntime.Run: "run", agentruntime.Ask: "ask", agentruntime.Reject: "reject"}[decision.Verdict]
}

func compression(_ *testing.T, in *js.Object) any {
	rows := list(in.Get("rows"))
	threshold := agentruntime.CompressionThreshold(in.Get("window"), rows)
	keep := agentruntime.KeepRecentTokens(threshold)
	summarized := []any{}
	if plan := agentruntime.PlanSummary(rows, rows, nil, keep); plan != nil {
		summarized = append(summarized, plan.MessageIDs...)
	}
	return js.Obj("keepRecentTokens", keep, "summarized", summarized, "threshold", threshold)
}

func buildContext(t *testing.T, in *js.Object) any {
	among := func(sources any) func(context.Context, []string) ([]string, error) {
		return func(_ context.Context, ids []string) ([]string, error) {
			return slices.DeleteFunc(slices.Clone(ids), func(id string) bool { return !slices.Contains(list(sources), any(id)) }), nil
		}
	}
	env := contextengine.Env{
		Now:               clock,
		LiteralMark:       func() string { return strings.Repeat("0", 24) },
		ValidateSources:   among(in.Get("revokedSources")),
		ToolNameMaxLength: 64,
	}
	if in.Has("deletedSources") {
		// A host from before this question does not know which ones were deleted.
		env.FindDeletedSources = among(in.Get("deletedSources"))
	}
	out, err := contextengine.Build(t.Context(), in.Without("deletedSources", "revokedSources"), env)
	if err != nil {
		t.Fatal(err)
	}
	result := js.Obj("messages", out.Messages)
	if out.Snapshot != nil {
		result.Set("sources", out.Snapshot.Get("sourceIds"))
	}
	return result
}

func request(t *testing.T, in *js.Object) any {
	name := js.AsString(in.Get("provider"))
	sent, err := modelruntime.Convert(&modelruntime.Call{
		Payload: js.AsObject(in.Get("payload")),
		Route:   modelruntime.Route{Provider: name, APIType: modelruntime.APITypeOf(name), Options: js.Obj(), APIKey: "offline"},
		Env:     func(string) (*string, bool) { return nil, true },
		Catalog: modelbank.DefaultCatalog(),
		Version: "0.0.0",
	})
	if err != nil {
		t.Fatal(err)
	}
	body, err := js.Parse(string(sent.Body))
	if err != nil {
		t.Fatal(err)
	}
	return js.Obj("body", body, "method", sent.Method, "url", sent.URL)
}

func retry(_ *testing.T, in *js.Object) any {
	waits := []any{}
	for attempt := 1; ; attempt++ {
		wait, again := agentruntime.ModelRetryDelay(js.AsString(in.Get("provider")), in.Get("error"), attempt)
		if !again {
			return js.Obj("waits", waits)
		}
		waits = append(waits, float64(wait))
	}
}

func stop(t *testing.T, in *js.Object) any {
	rounds, _ := in.Get("unresolvedToolFeedbackRounds").(float64)
	steps, _, err := agentruntime.AfterReply(&agentruntime.Turn{
		Sent:             list(in.Get("sent")),
		Policy:           &agentruntime.Policy{},
		Names:            agentruntime.ToolNames{MaxLength: 64},
		Finishing:        in.Get("forceFinish") == true,
		TimedOut:         in.Get("forceFinishReason") == "time_limit",
		UnresolvedRounds: int(rounds),
	})
	if err != nil {
		t.Fatal(err)
	}
	out := []any{}
	for _, step := range steps {
		kind := "reject"
		if step.Kind == agentruntime.StepFinish {
			kind = "finish"
		}
		out = append(out, js.Obj(kind, step.Reason))
	}
	return out
}

// plain forgets the order of keys, which no upstream reads.
func plain(t *testing.T, value any) any {
	t.Helper()
	var out any
	text, err := json.Marshal(value)
	if err == nil {
		err = json.Unmarshal(text, &out)
	}
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestCasesOfBothEngines(t *testing.T) {
	areas := map[string]func(*testing.T, *js.Object) any{
		"approval": approval, "compression": compression, "context": buildContext,
		"requests": request, "retry": retry, "stop": stop,
	}
	files, err := filepath.Glob(filepath.Join(directory, "*.json"))
	if err != nil || len(files) != len(areas) {
		t.Fatalf("%d files for %d kinds of rules, %v", len(files), len(areas), err)
	}
	for _, name := range files {
		area := strings.TrimSuffix(filepath.Base(name), ".json")
		answer := areas[area]
		if answer == nil {
			t.Fatalf("%s.json has no test here", area)
		}
		text, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		value, err := js.Parse(string(text))
		if err != nil {
			t.Fatal(err)
		}
		file := js.AsObject(value)
		for _, item := range list(file.Get("cases")) {
			one := js.AsObject(item)
			t.Run(area+"/"+js.AsString(one.Get("name")), func(t *testing.T) {
				got, want := plain(t, answer(t, js.AsObject(one.Get("input")))), plain(t, one.Get("output"))
				if reflect.DeepEqual(got, want) {
					return
				}
				gotText, _ := json.MarshalIndent(got, "", "  ")
				wantText, _ := json.MarshalIndent(want, "", "  ")
				t.Errorf("%s no longer gives what both agent engines have to give. If the change is meant, "+
					"make it in %s as well, then change this case in %s.json.\n got %s\nwant %s",
					js.AsString(file.Get("go")), js.AsString(file.Get("typescript")), area, gotText, wantText)
			})
		}
	}
}
