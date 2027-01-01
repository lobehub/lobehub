package modelclient

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// behind has a gateway on a real connection: how one breaks off is up to net/http.
func behind(t *testing.T, gateway http.HandlerFunc) *Upstream {
	t.Helper()
	u, _, _ := lonely(t, nil, nil)
	server := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, r *http.Request) {
		// Only then does the server notice that a client leaves.
		_, _ = io.Copy(io.Discard, r.Body)
		gateway(out, r)
	}))
	t.Cleanup(server.Close)
	u.HostURL, u.ServiceToken = server.URL, "service"
	return u
}

// dies ends the connection the way a process does that is killed.
func dies(t *testing.T, out http.ResponseWriter, said string) {
	t.Helper()
	connection, buffer, err := http.NewResponseController(out).Hijack()
	if err != nil {
		t.Error(err)
		return
	}
	_, _ = buffer.WriteString(said)
	_ = buffer.Flush()
	_ = connection.Close()
}

// chunked is the beginning of an answer whose end is still to come.
func chunked(headers, body string) string {
	head := "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\nAgent-Runtime-Router-Id: r\r\nAgent-Runtime-Channel-Id: c\r\n" + headers + "\r\n"
	return fmt.Sprintf("%s%x\r\n%s\r\n", head, len(body), body)
}

const (
	marks    = "Agent-Runtime-Interruption: marked\r\n"
	half     = `data: {"id":"c","choices":[{"index":0,"delta":{"content":"hel"}}]}` + "\n\n"
	thinking = `data: {"id":"c","choices":[{"index":0,"delta":{"reasoning_content":"hm"}}]}` + "\n\n"
	calling  = `data: {"id":"c","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"t1","type":"function","function":{"name":"write","arguments":"{\"a\":"}}]}}]}` + "\n\n"
)

func TestTheGatewayGoesAway(t *testing.T) {
	proxy := func(status int) http.HandlerFunc {
		return func(out http.ResponseWriter, _ *http.Request) { http.Error(out, "nobody is there", status) }
	}
	for name, one := range map[string]struct {
		gateway http.HandlerFunc
		sent    bool
	}{
		"before an answer": {func(out http.ResponseWriter, _ *http.Request) { dies(t, out, "") }, true},
		"in a header":      {func(out http.ResponseWriter, _ *http.Request) { dies(t, out, "HTTP/1.1 200 OK\r\nConte") }, true},
		"in a text":        {func(out http.ResponseWriter, _ *http.Request) { dies(t, out, chunked(marks, half)) }, true},
		"in a thought":     {func(out http.ResponseWriter, _ *http.Request) { dies(t, out, chunked(marks, thinking)) }, true},
		"in a tool call":   {func(out http.ResponseWriter, _ *http.Request) { dies(t, out, chunked(marks, calling)) }, true},
		"in its own answer": {func(out http.ResponseWriter, _ *http.Request) {
			dies(t, out, "HTTP/1.1 409 Conflict\r\nAgent-Runtime-Gateway: route\r\nContent-Length: 90\r\n\r\n{")
		}, true},
		"behind a proxy, 502": {proxy(502), true},
		"behind a proxy, 503": {proxy(503), false},
		"behind a proxy, 504": {proxy(504), true},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := behind(t, one.gateway).Call(t.Context(), ask(paid("openai", "m", "v1")), none)
			if sent, gone := engine.GatewayLeft(err); !gone || sent != one.sent {
				t.Errorf("gone %t, sent %t: %v", gone, sent, err)
			}
		})
	}
	t.Run("nobody listens", func(t *testing.T) {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		_ = listener.Close()
		u, _, _ := lonely(t, nil, nil)
		u.HostURL, u.ServiceToken = "http://"+listener.Addr().String(), "service"
		_, err = u.Call(t.Context(), ask(paid("openai", "m", "v1")), none)
		if sent, gone := engine.GatewayLeft(err); !gone || sent {
			t.Errorf("gone %t, sent %t: %v", gone, sent, err)
		}
	})
}

// What the gateway or a vendor says is an answer, whatever it is.
func TestTheGatewayIsThere(t *testing.T) {
	vendor := func(out http.ResponseWriter) { out.Header().Set("Agent-Runtime-Channel-Id", "c") }
	for name, one := range map[string]struct {
		gateway http.HandlerFunc
		kind    string
	}{
		"a vendor broke off": {func(out http.ResponseWriter, _ *http.Request) {
			out.Header().Set("Agent-Runtime-Interruption", "marked")
			_, _ = io.WriteString(out, half+string(interrupted))
		}, "ProviderStreamInterrupted"},
		"a gateway without marks": {func(out http.ResponseWriter, _ *http.Request) { dies(t, out, chunked("", half)) }, "ProviderStreamInterrupted"},
		"a vendor is busy": {func(out http.ResponseWriter, _ *http.Request) {
			vendor(out)
			refuse(out, 503, "busy")
		}, "ProviderBizError"},
		"the gateway refuses": {func(out http.ResponseWriter, _ *http.Request) {
			out.Header().Set("Agent-Runtime-Gateway", "refused")
			out.WriteHeader(503)
			_, _ = io.WriteString(out, `{"errorType":"InsufficientBudgetForModel","error":{"message":"no"}}`)
		}, "InsufficientBudgetForModel"},
		"the host fails": {func(out http.ResponseWriter, _ *http.Request) { http.Error(out, "Internal Server Error", 500) }, ""},
	} {
		t.Run(name, func(t *testing.T) {
			asked := 0
			u := behind(t, func(out http.ResponseWriter, r *http.Request) { asked++; one.gateway(out, r) })
			completion, err := u.Call(t.Context(), ask(paid("openai", "m", "v1")), none)
			if _, gone := engine.GatewayLeft(err); gone || asked != 1 {
				t.Fatalf("asked %d times: %v", asked, err)
			}
			failure := failureOf(t, err)
			if kind := failure.Type + js.AsString(failure.Detail.Get("errorType")); one.kind != "" && !strings.Contains(kind, one.kind) {
				t.Errorf("%s: %+v", kind, failure)
			}
			if completion != nil && completion.Content != "" && completion.Content != "hel" {
				t.Errorf("the answer is %q", completion.Content)
			}
		})
	}
}

// A vendor that breaks off is reported in the words it always was, whether the
// gateway says so or cuts the connection.
func TestAMarkChangesNoWords(t *testing.T) {
	said := func(gateway http.HandlerFunc) string {
		_, err := behind(t, gateway).Call(t.Context(), ask(paid("openai", "m", "v1")), none)
		failure := failureOf(t, err)
		return failure.Type + failure.Message + string(js.Stringify(failure.Detail)) + string(js.Stringify(failure.Cause))
	}
	cut := said(func(out http.ResponseWriter, _ *http.Request) { dies(t, out, chunked("", half)) })
	marked := said(func(out http.ResponseWriter, _ *http.Request) {
		out.Header().Set("Agent-Runtime-Router-Id", "r")
		out.Header().Set("Agent-Runtime-Channel-Id", "c")
		out.Header().Set("Agent-Runtime-Interruption", "marked")
		_, _ = io.WriteString(out, half+string(interrupted))
	})
	if cut != marked {
		t.Errorf("\n%s\n%s", cut, marked)
	}
}

// Only a gateway that is asked for marks may put one into an answer.
func TestTheGatewayIsAskedForMarks(t *testing.T) {
	asked := ""
	u := behind(t, func(out http.ResponseWriter, r *http.Request) {
		asked = r.Header.Get("Agent-Runtime-Interruption") + " " + r.Header.Get("Agent-Runtime-Error-Body")
		greet(out)
	})
	if _, err := u.Call(t.Context(), ask(paid("openai", "m", "v1")), none); err != nil || asked != "marked marked" {
		t.Errorf("%q: %v", asked, err)
	}
}

func TestAStoppedRequestIsNotGone(t *testing.T) {
	for _, answering := range []bool{false, true} {
		ctx, stop := context.WithCancel(t.Context())
		u := behind(t, func(out http.ResponseWriter, r *http.Request) {
			if answering {
				out.Header().Set("Agent-Runtime-Interruption", "marked")
				_, _ = io.WriteString(out, half)
				_ = http.NewResponseController(out).Flush()
			} else {
				stop()
			}
			<-r.Context().Done()
		})
		_, err := u.Call(ctx, ask(paid("openai", "m", "v1")), func(modelruntime.Event) error { stop(); return nil })
		if _, gone := engine.GatewayLeft(err); gone || !errors.Is(err, context.Canceled) {
			t.Errorf("answering %t: %v", answering, err)
		}
	}
}

// slow brings a text in pieces of n bytes, and then this error.
type slow struct {
	text string
	n    int
	last error
}

func (s *slow) Read(p []byte) (int, error) {
	n := copy(p, s.text[:min(s.n, len(s.text))])
	if s.text = s.text[n:]; s.text == "" {
		return n, s.last
	}
	return n, nil
}

func (*slow) Close() error { return nil }

func TestMarksInPieces(t *testing.T) {
	mark, broken := string(interrupted), errors.New("broken")
	told := string(errorBody) + `{"traceId":"log"}`
	for _, one := range []struct {
		text  string
		last  error
		want  string
		err   error
		lost  bool
		shown string
	}{
		{"hello" + mark, io.EOF, "hello", io.ErrUnexpectedEOF, false, ""},
		{mark, io.EOF, "", io.ErrUnexpectedEOF, false, ""},
		{"hello", io.EOF, "hello", nil, false, ""},
		{"hello" + mark[:9], io.EOF, "hello" + mark[:9], nil, false, ""},
		{"he" + mark + "llo", io.EOF, "he" + mark + "llo", nil, false, ""},
		{mark[:5] + mark, io.EOF, mark[:5], io.ErrUnexpectedEOF, false, ""},
		{"hello" + mark[:9], broken, "hello" + mark[:9], broken, true, ""},
		{"hello", io.ErrUnexpectedEOF, "hello", io.ErrUnexpectedEOF, true, ""},
		{"hello", errIdle, "hello", errIdle, false, ""},
		{"hello" + told, io.EOF, "hello", nil, false, `{"traceId":"log"}`},
		{told, io.EOF, "", nil, false, `{"traceId":"log"}`},
		{"hello" + told + mark, io.EOF, "hello", io.ErrUnexpectedEOF, false, `{"traceId":"log"}`},
		{"hello" + told[:len(told)-1], io.EOF, "hello" + told[:len(told)-1], nil, false, ""},
		{"hello" + told, broken, "hello" + told, broken, true, ""},
	} {
		for n := 1; n <= len(one.text); n++ {
			body := &gatewayBody{ReadCloser: &slow{one.text, n, one.last}}
			got, err := io.ReadAll(bufio.NewReaderSize(body, 16))
			if string(got) != one.want || !errors.Is(err, one.err) || (body.lost != nil) != one.lost {
				t.Fatalf("%q in pieces of %d: %q, %v, lost %v", one.text, n, got, err, body.lost)
			}
			if shown := string(js.Stringify(body.shown)); body.shown != nil && shown != one.shown || body.shown == nil && one.shown != "" {
				t.Fatalf("%q in pieces of %d shows %s", one.text, n, shown)
			}
		}
	}
}

// A chunk is passed on when it arrives, not with the next one.
func TestAMarkHoldsNothingBack(t *testing.T) {
	in, out := io.Pipe()
	go func() { _, _ = out.Write([]byte(half)) }()
	p := make([]byte, 1024)
	if n, err := (&gatewayBody{ReadCloser: in}).Read(p); err != nil || string(p[:n]) != half {
		t.Errorf("%q, %v", p[:n], err)
	}
}

// What the reader of an error gets to know comes after what the vendor said, which
// decides alone what kind of error it is.
func TestAnErrorIsExplained(t *testing.T) {
	const failed = `data: {"error":{"message":"m-2 is busy","code":"busy"}}` + "\n\n"
	told := string(errorBody) + `{"code":"paused","message":"m-2 is paused","retryAt":"later","traceId":"log"}`
	for name, one := range map[string]struct {
		header, text, late string
		status             int
		shown              bool
	}{
		"a refusal":                   {"marked", `{"error":{"message":"m-2 is busy"}}`, told, 400, true},
		"an error in an answer":       {"marked", half + failed, told, 200, true},
		"an error before the end":     {"marked", failed, "data: [DONE]\n\n" + told, 200, true},
		"a vendor that broke off":     {"marked", half, told + string(interrupted), 200, true},
		"a gateway from before this":  {"", `{"error":{"message":"m-2 is busy"}}`, "", 400, false},
		"nothing more to say":         {"marked", half + failed, "", 200, false},
		"something that is no object": {"marked", half + failed, string(errorBody) + "oops", 200, false},
	} {
		t.Run(name, func(t *testing.T) {
			u := behind(t, func(out http.ResponseWriter, _ *http.Request) {
				for name, value := range map[string]string{
					"Agent-Runtime-Channel-Id": "c", "Agent-Runtime-Interruption": "marked", "Agent-Runtime-Error-Body": one.header, "Agent-Runtime-Model-Names": `["m-2"]`,
					"Content-Type": map[bool]string{true: "text/event-stream", false: "application/json"}[one.status == 200],
				} {
					out.Header().Set(name, value)
				}
				out.WriteHeader(one.status)
				_, _ = io.WriteString(out, one.text)
				_ = http.NewResponseController(out).Flush()
				// The gateway books the call in between.
				time.Sleep(30 * time.Millisecond)
				_, _ = io.WriteString(out, one.late)
			})
			request := ask(paid("openai", "m", "v1"))
			request.Model = "chosen"
			_, err := u.Call(t.Context(), request, none)
			failure := failureOf(t, err)
			want := "undefined"
			if one.shown {
				want = `{"code":"paused","message":"chosen is paused","retryAt":"later","traceId":"log"}`
			}
			if got := failure.Detail.Get("_responseBody"); one.shown && string(js.Stringify(got)) != want || !one.shown && !js.IsUndefined(got) {
				t.Errorf("shows %v, not %s", got, want)
			}
			if failure.Type == "" && failure.Detail.Get("errorType") == js.Undefined || strings.Contains(string(js.Stringify(failure.Detail)), "m-2") {
				t.Errorf("%+v", failure)
			}
		})
	}
}

// A failed answer that does not end holds nobody up for long.
func TestTheEndOfAFailedAnswerIsLimited(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		in, _ := io.Pipe()
		began, body := time.Now(), &gatewayBody{ReadCloser: in}
		body.finish(t.Context(), &modelruntime.Failure{})
		if took := time.Since(began); took != tailTime || body.shown != nil {
			t.Errorf("waited %s", took)
		}
		began = time.Now()
		(&gatewayBody{ReadCloser: in}).finish(t.Context(), context.Canceled)
		if took := time.Since(began); took != 0 {
			t.Errorf("waited %s for an answer that did not fail", took)
		}
	})
}
