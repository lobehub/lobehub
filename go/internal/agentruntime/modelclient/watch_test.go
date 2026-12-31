package modelclient

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// silent answers a request with some parts, and then with nothing more.
func silent(t *testing.T, pause time.Duration, parts ...string) string {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		for i, part := range parts {
			if i == 0 {
				out.Header().Set("Content-Type", "text/event-stream")
			} else {
				time.Sleep(pause)
			}
			_, _ = io.WriteString(out, part)
			_ = http.NewResponseController(out).Flush()
		}
		<-r.Context().Done()
	}))
	t.Cleanup(server.Close)
	return server.URL
}

const word = `data: {"id":"c","choices":[{"index":0,"delta":{"content":"hel"}}]}` + "\n\n"

func TestSilentProvider(t *testing.T) {
	const short, long = 150 * time.Millisecond, time.Minute
	repeat := func(part string, times int) (out []string) {
		for range times {
			out = append(out, part)
		}
		return out
	}
	for name, c := range map[string]struct {
		limits  patience
		parts   []string
		stage   string
		content string
	}{
		"no response":           {patience{first: short, idle: long}, nil, "first_chunk", ""},
		"headers alone":         {patience{first: short, idle: long}, []string{""}, "first_chunk", ""},
		"half a comment":        {patience{first: short, idle: long}, []string{": still"}, "first_chunk", ""},
		"after the comments":    {patience{first: short, idle: short}, repeat(": still here\n", 30), "stream_idle", ""},
		"silence in the middle": {patience{first: long, idle: short}, []string{word}, "stream_idle", "hel"},
		"next to no output":     {patience{first: long, idle: long, slow: 1100 * time.Millisecond, again: long}, []string{strings.Replace(word, "hel", "", 1)}, "too_slow", ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			u := newUpstream(t, Config{}, nil)
			u.patience = c.limits
			route := u.route("openai", `{"baseURL":"`+silent(t, 20*time.Millisecond, c.parts...)+`"}`, js.Obj("apiKey", "k"))
			completion, err := u.Call(t.Context(), ask(route), none)
			failure := failureOf(t, err)
			detail := js.AsObject(failure.Detail.Get("error"))
			if failure.Type != responseTimeout || failure.Detail.Get("provider") != "openai" || detail.Get("stage") != c.stage || detail.Get("elapsedMs").(float64) < 150 {
				t.Errorf("%+v %s", failure, js.Stringify(failure.Detail))
			}
			if c.content != "" && (completion == nil || completion.Content != c.content) {
				t.Errorf("the output is lost: %+v", completion)
			}
		})
	}
}

// What arrives only leaves its time. The timer looks at it when it fires.
func TestManyCommentsSetFewTimers(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancelCause(t.Context())
		defer cancel(nil)
		w := patience{first: 600 * time.Second, idle: 300 * time.Second}.watch(cancel)
		defer w.close()
		set := func() *time.Timer {
			w.mu.Lock()
			defer w.mu.Unlock()
			return w.silence
		}
		w.heard()
		timer := set()
		if n := testing.AllocsPerRun(100_000, w.heard); n != 0 || set() != timer {
			t.Errorf("a comment sets a timer: %v allocations", n)
		}
		timers := 0
		for range 1000 {
			time.Sleep(time.Second)
			w.heard()
			if now := set(); now != timer {
				timer = now
				timers++
			}
		}
		if timers > 4 {
			t.Errorf("%d timers in 1000 seconds", timers)
		}
		time.Sleep(300*time.Second - 1)
		synctest.Wait()
		if ctx.Err() != nil {
			t.Error("ended too early:", context.Cause(ctx))
		}
		time.Sleep(1)
		synctest.Wait()
		if late, ok := context.Cause(ctx).(*lateAnswer); !ok || *late != (lateAnswer{"stream_idle", 300 * time.Second, 1300 * time.Second}) {
			t.Errorf("%+v", context.Cause(ctx))
		}
	})
}

// The limit of a silence in the middle counts from the first thing that arrives.
func TestLimitChangesOnceAnythingArrives(t *testing.T) {
	for _, limits := range []patience{{first: 600 * time.Second, idle: 300 * time.Second}, {first: 300 * time.Second, idle: 600 * time.Second}} {
		synctest.Test(t, func(t *testing.T) {
			ctx, cancel := context.WithCancelCause(t.Context())
			defer cancel(nil)
			w := limits.watch(cancel)
			defer w.close()
			time.Sleep(10 * time.Second)
			w.heard()
			<-ctx.Done()
			if late, ok := context.Cause(ctx).(*lateAnswer); !ok || *late != (lateAnswer{"stream_idle", limits.idle, limits.idle + 10*time.Second}) {
				t.Errorf("%+v", context.Cause(ctx))
			}
		})
	}
}

func TestSteadyAnswerIsLeftAlone(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, _ *http.Request) {
		out.Header().Set("Content-Type", "text/event-stream")
		for range 10 {
			_, _ = io.WriteString(out, word)
			_ = http.NewResponseController(out).Flush()
			time.Sleep(60 * time.Millisecond)
		}
		_, _ = io.WriteString(out, greeting)
	}))
	defer server.Close()
	u := newUpstream(t, Config{}, nil)
	u.patience = patience{first: 400 * time.Millisecond, idle: 400 * time.Millisecond, slow: 200 * time.Millisecond, again: 50 * time.Millisecond}
	completion, err := u.Call(t.Context(), ask(u.route("openai", `{"baseURL":"`+server.URL+`"}`, js.Obj("apiKey", "k"))), none)
	if err != nil || !strings.HasSuffix(completion.Content, "hello") {
		t.Fatalf("%v %+v", err, completion)
	}
}

// A comment shows that the provider is still there, like an event without
// output. It is no output itself.
func TestSignsOfLife(t *testing.T) {
	const emptyDelta = `data: {"id":"c","choices":[{"index":0,"delta":{}}]}` + "\n\n"
	const limit = 400 * time.Millisecond
	comments := map[string][]string{
		"comments":                   {": still here\n\n"},
		"comments without a gap":     {": still here\n"},
		"comments in two parts":      {": still", " here\n"},
		"comments that end with \\r": {": still here\r"},
	}
	messages := func(parts ...string) (out string) {
		for _, part := range parts {
			event, _ := js.Parse(part)
			out += "event: " + js.AsString(js.AsObject(event).Get("type")) + "\ndata: " + part + "\n\n"
		}
		return out
	}
	gemini := func(content string) string { return `data: {"candidates":[{` + content + "}]}\n\n" }
	ollama := func(text string, done bool) string {
		return string(js.Stringify(js.Obj("model", "m", "message", js.Obj("role", "assistant", "content", text), "done", done))) + "\n"
	}
	for api, c := range map[string]struct {
		begin, event, answer string
		comments             map[string][]string
	}{
		"anthropic": {
			messages(`{"type":"message_start","message":{"id":"msg","role":"assistant","model":"claude","content":[],"usage":{}}}`),
			messages(`{"type":"ping"}`),
			messages(
				`{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`,
				`{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}`,
				`{"type":"content_block_stop","index":0}`,
				`{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}`,
				`{"type":"message_stop"}`,
			), comments,
		},
		"openai":      {word, emptyDelta, greeting, comments},
		"responses":   {"", messages(`{"type":"response.in_progress"}`), messages(`{"type":"response.output_text.delta","item_id":"i","delta":"hello"}`, `{"type":"response.completed","response":{"id":"r","status":"completed"}}`), comments},
		"azure":       {word, emptyDelta, greeting, comments},
		"azureopenai": {word, emptyDelta, greeting, comments},
		"huggingface": {word, emptyDelta, greeting, comments},
		"cloudflare":  {"", "data: {\"response\":\"\"}\n\n", "data: {\"response\":\"hello\"}\n\ndata: [DONE]\n\n", comments},
		"google": {
			gemini(`"content":{"role":"model","parts":[{"text":"hel"}]}`), gemini(`"content":{"role":"model","parts":[]}`),
			gemini(`"content":{"role":"model","parts":[{"text":"hello"}]}`) + gemini(`"content":{"role":"model","parts":[]},"finishReason":"STOP"`), comments,
		},
		// Its format has no comments.
		"ollama": {ollama("hel", false), ollama("", false), ollama("hello", false) + ollama("", true), nil},
	} {
		type filled struct {
			begin  string
			filler []string
			limits patience
			stage  string
		}
		runs := map[string]filled{
			"events":              {c.begin, []string{c.event}, patience{first: limit, idle: limit}, ""},
			"blank lines":         {c.begin, []string{"\n"}, patience{first: limit, idle: limit}, "stream_idle"},
			"events are no words": {c.begin, []string{c.event}, patience{first: limit, idle: limit, slow: 8 * limit, again: limit}, "too_slow"},
		}
		if c.begin == "" {
			delete(runs, "blank lines") // It has nothing to go silent after.
		}
		for name, filler := range c.comments {
			runs[name] = filled{c.begin, filler, patience{first: limit, idle: limit}, ""}
			runs[name+" before the answer"] = filled{"", filler, patience{first: limit, idle: limit}, ""}
		}
		if c.comments != nil {
			runs["comments are no words"] = filled{c.begin, []string{": still here\n"}, patience{first: limit, idle: limit, slow: 8 * limit, again: limit}, "too_slow"}
		}
		for name, run := range runs {
			t.Run(api+"/"+name, func(t *testing.T) {
				t.Parallel()
				server := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, r *http.Request) {
					_, _ = io.Copy(io.Discard, r.Body)
					out.Header().Set("Content-Type", "text/event-stream")
					_, _ = io.WriteString(out, run.begin)
					// Beyond the limit of the case, and the last one until it is stopped.
					for i := 0; (i < 20 || run.stage != "") && r.Context().Err() == nil; i++ {
						_ = http.NewResponseController(out).Flush()
						time.Sleep(60 * time.Millisecond)
						_, _ = io.WriteString(out, run.filler[i%len(run.filler)])
					}
					if run.begin == "" {
						_, _ = io.WriteString(out, c.begin)
					}
					_, _ = io.WriteString(out, c.answer)
				}))
				t.Cleanup(server.Close)
				u := newUpstream(t, Config{}, nil)
				u.patience = run.limits
				ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
				defer cancel()
				channel, mode := api, ""
				if api == "responses" {
					channel, mode = "openai", "responses"
				}
				route := u.route(channel, "", js.Obj("apiKey", "k", "baseURL", server.URL, "baseURLOrAccountID", server.URL))
				request := ask(route)
				if mode != "" {
					request.Payload.Set("apiMode", mode)
				}
				completion, err := u.Call(ctx, request, none)
				if run.stage == "" {
					if err != nil || !strings.HasSuffix(completion.Content, "hello") {
						t.Fatalf("%v %+v", err, completion)
					}
					return
				}
				failure := failureOf(t, err)
				if failure.Type != responseTimeout || js.AsObject(failure.Detail.Get("error")).Get("stage") != run.stage {
					t.Errorf("%+v %s", failure, js.Stringify(failure.Detail))
				}
			})
		}
	}
}

// A document comes all at once, so its silence says nothing.
func TestDocumentMayTakeLonger(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, _ *http.Request) {
		time.Sleep(300 * time.Millisecond)
		out.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(out, `{"id":"c","choices":[{"index":0,"message":{"role":"assistant","content":"hello"},"finish_reason":"stop"}]}`)
	}))
	defer server.Close()
	u := newUpstream(t, Config{}, nil)
	u.patience = patience{first: 50 * time.Millisecond, idle: 50 * time.Millisecond}
	request := ask(u.route("openai", `{"baseURL":"`+server.URL+`"}`, js.Obj("apiKey", "k")))
	request.Payload.Set("stream", false)
	if completion, err := u.Call(t.Context(), request, none); err != nil || completion.Content != "hello" {
		t.Fatalf("%v %+v", err, completion)
	}
}

// A comment only keeps the request alive. The turn gets nothing for it, on no
// channel, so that people still learn that they wait.
func TestCommentsAreNoOutput(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		out.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(out, strings.Repeat(": still here\n", 3)+word+"data: [DONE]\n\n")
	}))
	defer server.Close()
	for name, billed := range map[string]bool{"a key of the user": false, "the deployment pays": true} {
		t.Run(name, func(t *testing.T) {
			u := newUpstream(t, Config{HostURL: server.URL, ServiceToken: "service"}, nil)
			route := u.route("openai", `{"baseURL":"`+server.URL+`"}`, js.Obj("apiKey", "k"))
			if billed {
				route = paid("openai", "gpt-4o", "v")
			}
			request := ask(route)
			output, asked := 0, ""
			request.Asked = func(document bool) { asked += fmt.Sprint(document, " ") }
			if completion, err := u.Call(t.Context(), request, func(event modelruntime.Event) error {
				if event.Writes() {
					output++
				}
				return nil
			}); err != nil || completion.Content != "hel" {
				t.Fatalf("%v %+v", err, completion)
			}
			if output != 1 || asked != "false " {
				t.Errorf("%d pieces of output, asked for a document: %s", output, asked)
			}
		})
	}
}

func TestSilentChannelMakesRoomForTheNext(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, _ *http.Request) { greet(out) }))
	defer server.Close()
	u := newUpstream(t, Config{}, nil)
	u.patience = patience{first: 100 * time.Millisecond, idle: time.Minute}
	route := func(address string) *agentruntimev1.ModelRoute {
		return u.route("openai", `{"baseURL":"`+address+`"}`, js.Obj("apiKey", "k"))
	}
	completion, err := u.Call(t.Context(), ask(route(silent(t, 0)), route(server.URL)), none)
	if err != nil || completion.Content != "hello" {
		t.Fatalf("%v %+v", err, completion)
	}
}

func TestStopOfTheUserKeepsItsMeaning(t *testing.T) {
	u := newUpstream(t, Config{}, nil)
	u.patience = patience{first: 5 * time.Second}
	ctx, stop := context.WithCancel(t.Context())
	time.AfterFunc(50*time.Millisecond, stop)
	_, err := u.Call(ctx, ask(u.route("openai", `{"baseURL":"`+silent(t, 0)+`"}`, js.Obj("apiKey", "k"))), none)
	var failure *modelruntime.Failure
	if err == nil || errors.As(err, &failure) {
		t.Fatalf("got %v", err)
	}
}

func TestPatienceOfTheDeployment(t *testing.T) {
	got := newUpstream(t, Config{}, map[string]string{
		"MODEL_FIRST_CHUNK_TIMEOUT": "90000", "MODEL_STREAM_IDLE_TIMEOUT": "soon", "MODEL_SLOW_RESPONSE_TIMEOUT": "0",
	}).patience
	if want := (patience{first: 90 * time.Second, idle: 300 * time.Second, again: time.Minute}); got != want {
		t.Errorf("%+v", got)
	}
}
