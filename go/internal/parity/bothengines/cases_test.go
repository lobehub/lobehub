// Package bothengines holds a few cases that the agent engine in TypeScript and
// this one both have to pass. The test in TypeScript reads the same files, in
// apps/server/src/modules/AgentRuntime/__tests__/bothEngines. They stand for
// each kind of rule and do not replace the tests next to the code.
package bothengines

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"testing/iotest"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/agentruntime/modelclient"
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

// continuation is an answer that Gemini gives in parts, each to a request of its
// own.
func continuation(t *testing.T, in *js.Object) any {
	parts, sent := list(in.Get("parts")), []any{}
	server := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, r *http.Request) {
		text, _ := io.ReadAll(r.Body)
		body, _ := js.Parse(string(text))
		part := js.AsObject(parts[min(len(sent), len(parts)-1)])
		sent = append(sent, body)
		if status, refused := part.Get("status").(float64); refused {
			out.Header().Set("Content-Type", "application/json")
			out.WriteHeader(int(status))
			_, _ = out.Write(js.Stringify(part.Get("body")))
			return
		}
		out.Header().Set("Content-Type", "text/event-stream")
		for _, event := range list(part.Get("events")) {
			_, _ = io.WriteString(out, js.AsString(event)+"\n\n")
		}
		_ = http.NewResponseController(out).Flush()
		if part.Get("broken") == true {
			panic(http.ErrAbortHandler)
		}
	}))
	defer server.Close()
	server.Config.ErrorLog = log.New(io.Discard, "", 0)

	converted, err := modelruntime.Convert(&modelruntime.Call{
		Payload: js.Obj("max_tokens", 200_000.0, "messages", []any{js.Obj("content", "hi", "role", "user")}, "model", in.Get("model")),
		Route:   modelruntime.Route{Provider: "google", APIType: "google", Options: js.Obj("baseURL", server.URL), APIKey: "offline"},
		Env:     func(string) (*string, bool) { return nil, true }, Catalog: modelbank.DefaultCatalog(), Version: "0.0.0",
	})
	if err != nil {
		t.Fatal(err)
	}
	ask := func(r *modelruntime.Request) (*http.Response, error) {
		return http.Post(r.URL, "application/json", strings.NewReader(string(r.Body)))
	}
	reply, err := ask(converted)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reply.Body.Close() }()
	read := func(reply *http.Response, options modelruntime.ReadOptions) []any {
		events := []any{}
		options.Provider = "google"
		_, err := converted.Read(t.Context(), reply, options, func(event modelruntime.Event) error {
			if event.Type != "speed" {
				events = append(events, js.Obj("data", event.Data, "type", event.Type))
			}
			return nil
		})
		var failed *modelruntime.Failure
		if err != nil && !errors.As(err, &failed) {
			t.Fatal(err)
		}
		return events
	}
	events := read(reply, modelruntime.ReadOptions{Continue: func(token string) (*http.Response, error) {
		next, err := converted.After(token)
		if err != nil {
			return nil, err
		}
		_ = reply.Body.Close()
		reply, err = ask(next)
		return reply, err
	}})
	// The model gateway asks for the parts itself and passes them on as one answer.
	relayed := &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(gateway(parts, len(sent)))}
	if got := read(relayed, modelruntime.ReadOptions{}); string(js.Stringify(got)) != string(js.Stringify(events)) {
		t.Errorf("through the gateway\n%s\nnot\n%s", js.Stringify(got), js.Stringify(events))
	}
	return js.Obj("events", events, "sent", sent)
}

// gateway is what the model gateway passes on of the first parts of an answer.
func gateway(parts []any, asked int) io.Reader {
	var all []io.Reader
	for i := range asked {
		part := js.AsObject(parts[min(i, len(parts)-1)])
		if i > 0 {
			mark := "continued"
			if part.Has("status") {
				mark = "refused"
			}
			all = append(all, strings.NewReader(":\nevent: agent-runtime."+mark+"\n\n"))
		}
		if part.Has("status") {
			all = append(all, strings.NewReader("data: "+string(js.Stringify(part.Get("body")))+"\n\n"))
		}
		for _, event := range list(part.Get("events")) {
			all = append(all, strings.NewReader(js.AsString(event)+"\n\n"))
		}
		switch {
		case part.Get("broken") != true:
		case i == asked-1:
			all = append(all, iotest.ErrReader(io.ErrUnexpectedEOF))
		default:
			all = append(all, strings.NewReader(`data: {"candidates":[{"content":{"parts":[{"te`))
		}
	}
	return io.MultiReader(all...)
}

// failure is what the turn keeps of a model call that failed: through the model
// gateway for the platform's own provider, and from the vendor for a channel of
// the user.
func failure(t *testing.T, in *js.Object) any {
	broken := in.Get("broken") == true
	name, model := js.AsString(in.Get("apiType")), js.AsString(in.Get("model"))
	server := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, r *http.Request) {
		out.Header().Set("Agent-Runtime-Channel-Id", "channel")
		marks := r.Header.Get("Agent-Runtime-Interruption")
		out.Header().Set("Agent-Runtime-Interruption", marks)
		told := r.Header.Get("Agent-Runtime-Error-Body")
		out.Header().Set("Agent-Runtime-Error-Body", told)
		if status, refused := in.Get("status").(float64); refused {
			out.Header().Set("Content-Type", "application/json")
			out.WriteHeader(int(status))
			_, _ = out.Write(js.Stringify(in.Get("body")))
		} else {
			out.Header().Set("Content-Type", "text/event-stream")
		}
		for _, event := range list(in.Get("events")) {
			_, _ = io.WriteString(out, js.AsString(event)+"\n\n")
		}
		if told != "" && in.Has("shown") {
			_, _ = io.WriteString(out, "\x00agent-runtime-gateway:error-body\x00"+string(js.Stringify(in.Get("shown"))))
		}
		if !broken {
			return
		}
		if marks != "" {
			// The connection to the gateway stays, only the vendor is gone.
			_, _ = io.WriteString(out, "\x00agent-runtime-gateway:interrupted\x00")
			return
		}
		_ = http.NewResponseController(out).Flush()
		panic(http.ErrAbortHandler)
	}))
	defer server.Close()
	server.Config.ErrorLog = log.New(io.Discard, "", 0)

	kept := func(provider string, completion *modelruntime.Completion, err error) any {
		var failed *modelruntime.Failure
		if err == nil {
			return js.Obj("answered", true)
		}
		if !errors.As(err, &failed) {
			t.Fatal(err)
		}
		value := agentruntime.FailureValue(failed, completion != nil)
		stored := agentruntime.StoredError(value, provider)
		stored.Set("body", js.AsObject(stored.Get("body")).Without("stack"))
		return js.Obj("stored", stored, "waits", waitsAfter(provider, value))
	}
	none := func(modelruntime.Event) error { return nil }
	payload := js.Obj("messages", []any{js.Obj("content", "hi", "role", "user")}, "model", model, "stream", true)

	platform, err := modelclient.New(modelclient.Config{
		Version: "0.0.0", Log: slog.New(slog.DiscardHandler), HostURL: server.URL, ServiceToken: "offline", Env: func(name string) (string, bool) {
			return base64.StdEncoding.EncodeToString(make([]byte, 32)), name == "KEY_VAULTS_SECRET"
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	answer, err := platform.Call(t.Context(), &engine.Request{
		Turn: "op", LLMCall: "call", Step: 1, Attempt: 1, MaxAttempts: 1, Model: model, Payload: payload, StartedAt: time.Now(),
		Route: &agentruntimev1.ModelRoute{
			Provider: "lobehub", Model: model, ApiType: name, Billed: true, OptionsJson: "{}",
			CardJson: string(js.Stringify(js.Obj("imageOutput", in.Get("outputsImages") == true))),
		},
	}, none)
	routed := kept("lobehub", answer, err)

	converted, err := modelruntime.Convert(&modelruntime.Call{
		Payload: payload,
		Route:   modelruntime.Route{Provider: name, APIType: name, Options: js.Obj("baseURL", server.URL), APIKey: "offline"},
		Env:     func(string) (*string, bool) { return nil, true }, Catalog: modelbank.DefaultCatalog(), Version: "0.0.0",
	})
	if err != nil {
		t.Fatal(err)
	}
	reply, err := http.Post(converted.URL, "application/json", strings.NewReader(string(converted.Body)))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reply.Body.Close() }()
	answer, err = converted.Read(t.Context(), reply, modelruntime.ReadOptions{Provider: name}, none)
	return js.Obj("ownChannel", kept(name, answer, err), "platform", routed)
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
	return js.Obj("waits", waitsAfter(js.AsString(in.Get("provider")), in.Get("error")))
}

// waitsAfter is how long a turn waits before each time it asks again.
func waitsAfter(provider string, value any) []any {
	waits := []any{}
	for attempt := 1; ; attempt++ {
		wait, again := agentruntime.ModelRetryDelay(provider, value, attempt)
		if !again {
			return waits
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
		"approval": approval, "compression": compression, "context": buildContext, "continuation": continuation,
		"failure": failure, "requests": request, "retry": retry, "stop": stop,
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
