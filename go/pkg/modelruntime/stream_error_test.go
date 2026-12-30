package modelruntime

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"syscall"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// Old error types are numbers. The page picks its card by them, so they have
// to stay numbers.
func TestAStreamErrorKeepsItsClassification(t *testing.T) {
	for data, want := range map[string]string{
		`{"message":"Forbidden","type":403,"body":{"plan":"free"}}`:              `{"type":403,"body":{"plan":"free"},"errorType":403,"_responseBody":{"plan":"free"}}`,
		`{"errorType":429,"type":"x","error":{"message":"slow"},"provider":"p"}`: `{"errorType":429,"type":"x","error":{"message":"slow"},"provider":"p","_responseBody":{"error":{"message":"slow"},"provider":"p"}}`,
		`{"message":"m","type":"InvalidProviderAPIKey"}`:                         `{"type":"InvalidProviderAPIKey","errorType":"InvalidProviderAPIKey"}`,
		`{"message":"m","errorType":418,"type":"InvalidProviderAPIKey"}`:         `{"errorType":418,"type":"InvalidProviderAPIKey"}`,
		`{"message":"m","errorType":null,"type":500}`:                            `{"errorType":500,"type":500}`,
		`{"message":"m","type":"api_error"}`:                                     `{"type":"api_error"}`,
	} {
		value, err := js.Parse(data)
		if err != nil {
			t.Fatal(err)
		}
		if got := string(js.Stringify(streamExecutionError(value).Detail)); got != want {
			t.Errorf("%s: got %s", data, got)
		}
	}
}

func TestALostConnectionDoesNotNameItsAddresses(t *testing.T) {
	at := func(port int) net.Addr { return &net.TCPAddr{IP: net.IPv4(192, 0, 2, 1), Port: port} }
	lost := lostConnection(&net.OpError{Op: "read", Net: "tcp", Source: at(1), Addr: at(2), Err: os.NewSyscallError("read", syscall.ETIMEDOUT)})
	if said := js.AsString(lost.behind().Get("message")); strings.Contains(said, "192.0.2.1") || !strings.HasPrefix(said, "read ") {
		t.Fatal(said)
	}
}

func TestOpenRouterRawErrorUnwrappingAndRequestBodyTooLarge(t *testing.T) {
	body := js.Obj(
		"code", float64(400),
		"message", "Provider returned error",
		"metadata", js.Obj(
			"provider_name", "Google",
			"raw", `{"error":{"code":400,"message":"The provided file exceeds the maximum supported size limit."}}`,
		),
	)
	r := &reading{endpoint: "https://openrouter.ai/api/v1", provider: "openrouter"}
	failure := r.openAIFailure(apiError(400, body, "[400 ]Provider returned error", nil))
	if failure.Type != "RequestBodyTooLarge" {
		t.Fatalf("expected RequestBodyTooLarge, got %q", failure.Type)
	}
	errObj := js.AsObject(failure.Detail.Get("error"))
	if got := js.AsString(errObj.Get("message")); got != "The provided file exceeds the maximum supported size limit." {
		t.Fatalf("expected unwrapped message, got %q", got)
	}
}

func TestGoogleStreamDisconnectClassification(t *testing.T) {
	s := &modelStream{reading: &reading{provider: "google"}}
	out := s.googleStreamError(&ModelError{
		Name:    "TypeError",
		Message: "terminated",
		Cause:   &ModelError{Name: "SocketError", Message: "other side closed", code: "UND_ERR_SOCKET"},
	}, false)
	if got := js.AsString(out.Get("type")); got != "ProviderStreamInterrupted" {
		t.Fatalf("expected ProviderStreamInterrupted, got %q", got)
	}
}

func TestHasZeroOutputAndZeroBilling(t *testing.T) {
	if !((*Completion)(nil)).HasZeroOutputAndZeroBilling() {
		t.Fatal("nil completion should be zero-output/zero-billing")
	}
	if !(&Completion{}).HasZeroOutputAndZeroBilling() {
		t.Fatal("empty completion should be zero-output/zero-billing")
	}
	if (&Completion{Content: "hello"}).HasZeroOutputAndZeroBilling() {
		t.Fatal("text completion must not be zero-output")
	}
	if !(&Completion{ReportedCost: js.Undefined}).HasZeroOutputAndZeroBilling() {
		t.Fatal("completion with Undefined ReportedCost should be zero-output/zero-billing")
	}
	if (&Completion{ReportedCost: 0.0012}).HasZeroOutputAndZeroBilling() {
		t.Fatal("completion with provider-reported cost must not be zero-billing")
	}
	if (&Completion{Usage: js.Obj("cost", 0.01)}).HasZeroOutputAndZeroBilling() {
		t.Fatal("billed completion must not be zero-billing")
	}
	if (&Completion{Usage: js.Obj("totalOutputTokens", float64(5))}).HasZeroOutputAndZeroBilling() {
		t.Fatal("output-token completion must not be zero-billing")
	}
}

func TestMidStreamUpstreamFailureClassificationAcrossProtocols(t *testing.T) {
	t.Run("anthropic SSE event: error with Upstream request failed", func(t *testing.T) {
		req, err := Convert(&Call{
			Version: "1",
			Env:     func(string) (*string, bool) { return nil, true },
			Route:   Route{Provider: "anthropic", APIType: "anthropic", APIKey: "k"},
			Payload: js.Obj(
				"messages", []any{js.Obj("content", "hi", "role", "user")},
				"model", "claude-sonnet-4-6",
				"stream", true,
			),
		})
		if err != nil {
			t.Fatal(err)
		}

		cases := []struct {
			name         string
			sse          string
			wantZeroCost bool
			wantContent  string
		}{
			{
				name: "partial text then Upstream request failed",
				sse: strings.Join([]string{
					`event: message_start`,
					`data: {"type":"message_start","message":{"id":"msg_1","model":"claude-sonnet-4-6","usage":{"input_tokens":10,"output_tokens":0}}}`,
					``,
					`event: content_block_delta`,
					`data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"partial"}}`,
					``,
					`event: error`,
					`data: {"type":"error","error":{"type":"api_error","message":"Upstream request failed"}}`,
					``,
					``,
				}, "\n"),
				wantZeroCost: false,
				wantContent:  "partial",
			},
			{
				name: "providerReportedCost then Upstream request failed",
				sse: strings.Join([]string{
					`event: message_start`,
					`data: {"type":"message_start","message":{"id":"msg_2","model":"claude-sonnet-4-6","usage":{"input_tokens":10,"output_tokens":0,"cost":0.0012}}}`,
					``,
					`event: error`,
					`data: {"type":"error","error":{"type":"api_error","message":"Upstream request failed"}}`,
					``,
					``,
				}, "\n"),
				wantZeroCost: false,
			},
			{
				name: "zero output and zero billing then Upstream request failed",
				sse: strings.Join([]string{
					`event: message_start`,
					`data: {"type":"message_start","message":{"id":"msg_3","model":"claude-sonnet-4-6","usage":{"input_tokens":10,"output_tokens":0}}}`,
					``,
					`event: error`,
					`data: {"type":"error","error":{"type":"api_error","message":"Upstream request failed"}}`,
					``,
					``,
				}, "\n"),
				wantZeroCost: true,
			},
		}

		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				resp := &http.Response{
					StatusCode: 200,
					Status:     "200 OK",
					Header:     http.Header{"Content-Type": []string{"text/event-stream"}},
					Body:       io.NopCloser(strings.NewReader(tc.sse)),
				}
				completion, readErr := req.Read(context.Background(), resp, ReadOptions{}, func(Event) error { return nil })
				var failed *Failure
				if !errors.As(readErr, &failed) {
					t.Fatalf("expected *Failure, got %v", readErr)
				}
				if failed.Type != "ProviderStreamInterrupted" {
					t.Fatalf("expected ProviderStreamInterrupted, got %q (detail=%s)", failed.Type, js.Stringify(failed.Detail))
				}
				if completion.Content != tc.wantContent {
					t.Fatalf("expected content %q, got %q", tc.wantContent, completion.Content)
				}
				if got := completion.HasZeroOutputAndZeroBilling(); got != tc.wantZeroCost {
					t.Fatalf("HasZeroOutputAndZeroBilling() = %v, want %v", got, tc.wantZeroCost)
				}
			})
		}
	})

	t.Run("anthropic inline relay error frame", func(t *testing.T) {
		s := &modelStream{reading: &reading{provider: "anthropic"}, completed: &Completion{ReportedCost: js.Undefined}}
		events := s.messagesEvents(js.Obj(
			"type", "error",
			"error", js.Obj("type", "api_error", "message", "Upstream request failed"),
		))
		if len(events) != 1 || js.AsString(js.AsObject(events[0].Data).Get("type")) != "ProviderStreamInterrupted" {
			t.Fatalf("expected ProviderStreamInterrupted, got %+v", events)
		}
	})

	t.Run("chat completions streamFailure", func(t *testing.T) {
		s := &modelStream{reading: &reading{provider: "openai", model: "gpt-5"}}
		for _, msg := range []string{
			"Upstream request failed",
			"The request failed before the response finished",
			"The stream was interrupted by a temporary service issue",
		} {
			out := s.streamFailure(&ModelError{Name: "Error", Message: msg}, nil)
			if got := js.AsString(out.Get("errorType")); got != "ProviderStreamInterrupted" {
				t.Fatalf("message=%q: expected ProviderStreamInterrupted, got %q", msg, got)
			}
		}
		// Specific non-fallback error patterns must not be overridden into ProviderStreamInterrupted.
		out := s.streamFailure(&ModelError{Name: "Error", Message: "400 Upstream request failed: Model is unavailable."}, nil)
		if got := js.AsString(out.Get("errorType")); got != "ProviderBizError" {
			t.Fatalf("expected ProviderBizError for specific non-fallback message, got %q", got)
		}
	})

	t.Run("responses reportedError", func(t *testing.T) {
		s := &modelStream{reading: &reading{provider: "openai"}}
		out := s.reportedError(js.Obj("code", "server_error", "message", "Upstream request failed"))
		if got := js.AsString(out.Get("type")); got != "ProviderStreamInterrupted" {
			t.Fatalf("expected ProviderStreamInterrupted, got %q", got)
		}
	})

	t.Run("google googleStreamError", func(t *testing.T) {
		s := &modelStream{reading: &reading{provider: "google"}}
		for _, msg := range []string{
			"Upstream request failed",
			"The request failed before the response finished",
		} {
			out := s.googleStreamError(&ModelError{Name: "Error", Message: msg}, true)
			if got := js.AsString(out.Get("type")); got != "ProviderStreamInterrupted" {
				t.Fatalf("message=%q: expected ProviderStreamInterrupted, got %q", msg, got)
			}
		}
	})
}
