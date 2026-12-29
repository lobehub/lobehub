package modelclient

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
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
		"no response":            {patience{first: short, idle: long}, nil, "first_chunk", ""},
		"headers alone":          {patience{first: short, idle: long}, []string{""}, "first_chunk", ""},
		"comments are no answer": {patience{first: short, idle: long}, repeat(": still here\n\n", 30), "first_chunk", ""},
		"silence in the middle":  {patience{first: long, idle: short}, []string{word}, "stream_idle", "hel"},
		"next to no output":      {patience{first: long, idle: long, slow: 1100 * time.Millisecond, again: long}, []string{strings.Replace(word, "hel", "", 1)}, "too_slow", ""},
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
	if want := (patience{first: 90 * time.Second, idle: 180 * time.Second, again: time.Minute}); got != want {
		t.Errorf("%+v", got)
	}
}
