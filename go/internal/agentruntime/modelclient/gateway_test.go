package modelclient

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"google.golang.org/protobuf/encoding/protojson"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

func gated(t *testing.T, answers http.HandlerFunc) (*Upstream, *world) {
	u, w, _ := lonely(t, nil, answers)
	u.HostURL, u.ServiceToken = "http://host:3210/", "service"
	u.web.host = &http.Client{Transport: w}
	return u, w
}

func paid(api, model, revision string) *agentruntimev1.ModelRoute {
	return &agentruntimev1.ModelRoute{Provider: "lobehub", Model: model, ApiType: api, Billed: true, Revision: revision, RouterId: "r", ChannelId: "c-" + revision,
		OptionsJson: `{"region":"us-east-1","project":"p","location":"global"}`}
}

func TestBilledRequest(t *testing.T) {
	u, w := gated(t, func(out http.ResponseWriter, _ *http.Request) { greet(out) })
	request := ask(paid("openai", "m", "v1"), u.route("openai", "", js.Obj("apiKey", "k")))
	request.Step = 7
	completion, err := u.Call(t.Context(), request, none)
	if err != nil || completion.Content != "hello" {
		t.Fatal(completion, err)
	}
	sent := w.said[0]
	if sent.host != "host:3210" || sent.path != "/internal/llm/chat-completions" {
		t.Errorf("sent to %s%s", sent.host, sent.path)
	}
	for name, want := range map[string]string{
		"Authorization": "Bearer service", "Agent-Runtime-Turn-Id": "op_1", "Agent-Runtime-Llm-Call-Id": "call_1", "Agent-Runtime-Step": "7", "Agent-Runtime-Trigger": "chat", "Agent-Runtime-Route-Revision": "v1",
		"Agent-Runtime-Router-Id": "r", "Agent-Runtime-Channel-Id": "c-v1", "Agent-Runtime-Model": "m", "Agent-Runtime-Upstream-Url": "https://api.openai.com/v1/chat/completions", "Content-Type": "application/json",
	} {
		if got := sent.header.Get(name); got != want {
			t.Errorf("%s is %q, not %q", name, got, want)
		}
	}
	if tokens := sent.header.Get("Agent-Runtime-Estimated-Input-Tokens"); tokens == "" || tokens == "0" {
		t.Errorf("%q tokens", tokens)
	}
	// The body is the one a vendor would get.
	direct, there, _ := lonely(t, nil, func(out http.ResponseWriter, _ *http.Request) { greet(out) })
	route := direct.route("openai", "", js.Obj("apiKey", "k"))
	if _, err := direct.Call(t.Context(), ask(route), none); err != nil || there.said[0].body != sent.body {
		t.Errorf("%v\n%s\n%s", err, there.said[0].body, sent.body)
	}
	request.Summary = true
	_, _ = u.Call(t.Context(), request, none)
	request.Start.Scope.Visitor = &agentruntimev1.Visitor{}
	_, _ = u.Call(t.Context(), request, none)
	if a, b := w.said[1].header.Get("Agent-Runtime-Trigger"), w.said[2].header.Get("Agent-Runtime-Trigger"); a != "context_compression" || b != "agent_share" {
		t.Errorf("triggers %s and %s", a, b)
	}
}

func TestBilledProtocols(t *testing.T) {
	u, w := gated(t, func(out http.ResponseWriter, _ *http.Request) { refuse(out, 500, "busy") })
	for _, test := range [][3]string{
		{"anthropic", "claude-sonnet-4-5", "messages"}, {"google", "gemini-2.5-flash", "generate-content"}, {"vertexai", "gemini-2.5-flash", "generate-content"},
		{"bedrock", "us.anthropic.claude-sonnet-4-20250514-v1:0", "bedrock-invoke"}, {"xai", "grok-4", "responses"}, {"zhipu", "glm-4.6", "chat-completions"},
	} {
		w.said = nil
		_, err := u.Call(t.Context(), ask(paid(test[0], test[1], "v")), none)
		failureOf(t, err)
		if len(w.said) != 1 || w.said[0].path != "/internal/llm/"+test[2] {
			t.Errorf("%s: %+v", test[0], w.said)
			continue
		}
		for name, values := range w.said[0].header {
			if strings.Contains(strings.Join(values, " "), "gateway") {
				t.Errorf("%s: %s is %v", test[0], name, values)
			}
		}
	}
}

func TestGatewayMovesTheRoute(t *testing.T) {
	next, _ := protojson.Marshal(paid("anthropic", "claude-sonnet-4-5", "v2"))
	u, w := gated(t, func(out http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Agent-Runtime-Route-Revision") == "v2" {
			out.Header().Set("Agent-Runtime-Channel-Id", "c-v2")
			refuse(out, 503, "busy")
			return
		}
		out.Header().Set("Agent-Runtime-Gateway", "route")
		out.WriteHeader(409)
		_, _ = fmt.Fprintf(out, `{"route":%s}`, next)
	})
	request := ask(paid("openai", "m", "v1"))
	for call := range 2 {
		_, err := u.Call(t.Context(), request, none)
		if failure := failureOf(t, err); failure.Status != 503 {
			t.Fatal(err)
		}
		// The second call knows the route.
		if len(w.said) != 2+call {
			t.Fatalf("%d requests", len(w.said))
		}
	}
	first, second := w.said[0], w.said[1]
	if second.path != "/internal/llm/messages" || !strings.Contains(second.body, `"model":"claude-sonnet-4-5"`) ||
		first.header.Get("Agent-Runtime-Llm-Call-Id") != second.header.Get("Agent-Runtime-Llm-Call-Id") || second.header.Get("Agent-Runtime-Channel-Id") != "c-v2" {
		t.Errorf("%+v", second)
	}
	// Another turn asks again.
	request.Turn, w.said = "op_2", nil
	_, _ = u.Call(t.Context(), request, none)
	if len(w.said) != 2 {
		t.Errorf("%d requests", len(w.said))
	}
}

// The gateway asks for the images of a request whose vendor cannot download
// them. That is no other route, so nothing is remembered.
func TestGatewayAsksForTheImages(t *testing.T) {
	first, _ := protojson.Marshal(paid("openai", "m", "v1"))
	second, _ := protojson.Marshal(paid("openai", "m2", "v2"))
	turnAround := func(out http.ResponseWriter, body string) {
		out.Header().Set("Agent-Runtime-Gateway", "route")
		out.WriteHeader(409)
		_, _ = io.WriteString(out, body)
	}
	images := fmt.Sprintf(`{"route":%s,"inlineImages":true}`, first)
	for name, test := range map[string]struct {
		answers func(out http.ResponseWriter, revision string, inline bool)
		calls   int
		asked   string
		fails   bool
	}{
		"it works": {func(out http.ResponseWriter, _ string, inline bool) {
			if inline {
				greet(out)
			} else {
				turnAround(out, images)
			}
		}, 2, "host:3210 url, host:3210 inline, host:3210 url, host:3210 inline", false},
		"the next channel": {func(out http.ResponseWriter, revision string, inline bool) {
			switch {
			case revision == "v2":
				greet(out)
			case inline:
				turnAround(out, fmt.Sprintf(`{"route":%s}`, second))
			default:
				turnAround(out, images)
			}
		}, 1, "host:3210 url, host:3210 inline, host:3210 url", false},
		"never enough": {func(out http.ResponseWriter, _ string, _ bool) { turnAround(out, images) }, 1, "host:3210 url, host:3210 inline", true},
	} {
		t.Run(name, func(t *testing.T) {
			u, w := gated(t, nil)
			w.answers = func(out http.ResponseWriter, r *http.Request) {
				if r.URL.Host == "files" {
					sendsPicture(out)
					return
				}
				body, _ := io.ReadAll(r.Body)
				test.answers(out, r.Header.Get("Agent-Runtime-Route-Revision"), strings.Contains(string(body), "base64"))
			}
			for range test.calls {
				completion, err := u.Call(t.Context(), pictured(paid("openai", "m", "v1")), none)
				if test.fails {
					refusalOf(t, err)
				} else if err != nil || completion.Content != "hello" {
					t.Fatal(completion, err)
				}
			}
			if got := w.asked(); got != test.asked {
				t.Errorf("asked %s", got)
			}
			for _, s := range w.said {
				if s.host != "files" && s.header.Get("Agent-Runtime-Llm-Call-Id") != "call_1" {
					t.Error(s.header)
				}
			}
		})
	}
}

func TestGatewayAnswers(t *testing.T) {
	for _, test := range []struct {
		name, header, body string
		status             int
		kind, message      string
	}{
		{"quota", "refusal", `{"errorType":"FreePlanLimit","error":{"message":"no more"},"provider":"lobehub"}`, 402, "FreePlanLimit", "no more"},
		{"no text", "refusal", `{"errorType":"SubscriptionPlanLimit"}`, 429, "SubscriptionPlanLimit", "SubscriptionPlanLimit"},
		{"a number", "refusal", `{"errorType":403,"error":{"message":"not yours"},"provider":"lobehub"}`, 403, "403", "not yours"},
		{"nothing", "refusal", `oops`, 500, "AgentRuntimeError", "The model gateway refused the request without a reason"},
		{"a vendor's conflict", "", `{"error":{"message":"conflict"}}`, 409, "ProviderBizError", ""},
	} {
		u, w := gated(t, func(out http.ResponseWriter, _ *http.Request) {
			if test.header != "" {
				out.Header().Set("Agent-Runtime-Gateway", test.header)
			}
			out.Header().Set("Content-Type", "application/json")
			out.WriteHeader(test.status)
			_, _ = io.WriteString(out, test.body)
		})
		completion, err := u.Call(t.Context(), ask(paid("openai", "m", "v1"), paid("openai", "m", "v1")), none)
		failure := failureOf(t, err)
		if completion != nil || test.kind != failure.Type || test.message != "" && failure.Message != test.message || len(w.said) != 1 {
			t.Errorf("%s: %+v after %d requests", test.name, failure, len(w.said))
		}
	}
}

// A model may have any number of channels. The engine asks all of them, as the
// gateway does by itself when their bodies are the same.
func TestGatewayMovesThroughEveryChannel(t *testing.T) {
	const channels = 9
	for name, test := range map[string]struct {
		works bool
		id    func(at int) string
	}{
		"only the last one works":      {true, func(at int) string { return fmt.Sprint("c-", at) }},
		"none works":                   {false, func(at int) string { return fmt.Sprint("c-", at) }},
		"channels that have no id":     {true, func(int) string { return "" }},
		"none works, and none has ids": {false, func(int) string { return "" }},
	} {
		t.Run(name, func(t *testing.T) {
			route := func(at int) *agentruntimev1.ModelRoute {
				out := paid("openai", "m", fmt.Sprint("v", at))
				out.ChannelId = test.id(at)
				return out
			}
			u, w := gated(t, func(out http.ResponseWriter, r *http.Request) {
				var at int
				_, _ = fmt.Sscanf(r.Header.Get("Agent-Runtime-Route-Revision"), "v%d", &at)
				if at < channels {
					next, _ := protojson.Marshal(route(at + 1))
					out.Header().Set("Agent-Runtime-Gateway", "route")
					out.WriteHeader(409)
					_, _ = fmt.Fprintf(out, `{"route":%s}`, next)
					return
				}
				out.Header().Set("Agent-Runtime-Channel-Id", test.id(at))
				if test.works {
					greet(out)
				} else {
					refuse(out, 503, "the last one is busy")
				}
			})
			completion, err := u.Call(t.Context(), ask(route(1)), none)
			if len(w.said) != channels {
				t.Errorf("%d requests, last error %v", len(w.said), err)
			}
			if test.works {
				if err != nil || completion.Content != "hello" {
					t.Fatal(completion, err)
				}
			} else if failure := failureOf(t, err); failure.Status != 503 || !strings.Contains(fmt.Sprint(failure), "the last one is busy") {
				t.Errorf("%+v", failure)
			}
		})
	}
}

// Every channel refuses the address of the image, and then the image itself.
func TestGatewayAsksEveryChannelForTheImages(t *testing.T) {
	const channels = 9
	for name, test := range map[string]struct{ ids, sameBody, works bool }{
		"only the last one works":     {true, false, true},
		"none works":                  {true, false, false},
		"one body for all":            {true, true, false},
		"no ids":                      {false, false, false},
		"no ids and one body for all": {false, true, false},
	} {
		t.Run(name, func(t *testing.T) {
			route := func(at int) *agentruntimev1.ModelRoute {
				out := paid("openai", "m", fmt.Sprint("v", at))
				if test.sameBody {
					out.Revision = "v"
				}
				out.ChannelId = ""
				if test.ids {
					out.ChannelId = fmt.Sprint("c-", at)
				}
				out.OptionsJson = fmt.Sprintf(`{"baseURL":"https://relay-%d.test/v1"}`, at)
				return out
			}
			at, asked := 1, 0
			u, w := gated(t, nil)
			w.answers = func(out http.ResponseWriter, r *http.Request) {
				if r.URL.Host == "files" {
					sendsPicture(out)
					return
				}
				asked++
				body, _ := io.ReadAll(r.Body)
				inline := strings.Contains(string(body), "base64")
				switch {
				case at == channels && inline && test.works:
					greet(out)
					return
				case at == channels && inline:
					out.Header().Set(channelHeader, route(at).ChannelId)
					out.Header().Set(errorBodyHeader, marked)
					out.WriteHeader(400)
					_, _ = io.WriteString(out, `{"error":{"message":"the last one cannot read it"}}`+string(errorBody)+`{"traceId":"log"}`)
					return
				case inline:
					at++
				}
				next, _ := protojson.Marshal(route(at))
				out.Header().Set(gatewayHeader, "route")
				out.WriteHeader(409)
				_, _ = fmt.Fprintf(out, `{"route":%s,"inlineImages":%t}`, next, !inline)
			}
			completion, err := u.Call(t.Context(), pictured(route(1)), none)
			if asked != 2*channels {
				t.Errorf("%d requests, last error %v", asked, err)
			}
			if test.works {
				if err != nil || completion.Content != "hello" {
					t.Fatal(completion, err)
				}
				return
			}
			failure := failureOf(t, err)
			if !strings.Contains(fmt.Sprint(failure), "the last one cannot read it") {
				t.Error(failure)
			}
			if got := string(js.Stringify(failure.Detail.Get("_responseBody"))); got != `{"traceId":"log"}` {
				t.Error(got)
			}
		})
	}
}

func TestGatewayThatNeverAgrees(t *testing.T) {
	for body, requests := range map[string]int{
		`{"route":{"provider":"lobehub","model":"m","apiType":"openai","billed":true}}`: 2 + returns, `{"route":{"somethingNew":1}}`: 1, `{}`: 1,
	} {
		u, w := gated(t, func(out http.ResponseWriter, _ *http.Request) {
			out.Header().Set("Agent-Runtime-Gateway", "route")
			out.WriteHeader(409)
			_, _ = io.WriteString(out, body)
		})
		_, err := u.Call(t.Context(), ask(paid("openai", "m", "v1")), none)
		if refusalOf(t, err); len(w.said) != requests {
			t.Errorf("%s: %d requests", body, len(w.said))
		}
	}
	// Two instances with different channels, and one whose revisions never repeat.
	for name, channels := range map[string]int{"two in turn": 2, "ever new revisions": 1} {
		answers := 0
		u, w := gated(t, func(out http.ResponseWriter, _ *http.Request) {
			answers++
			route := paid("openai", "m", fmt.Sprint("v", answers))
			route.ChannelId = fmt.Sprint("c-", answers%channels)
			next, _ := protojson.Marshal(route)
			out.Header().Set("Agent-Runtime-Gateway", "route")
			out.WriteHeader(409)
			_, _ = fmt.Fprintf(out, `{"route":%s}`, next)
		})
		_, err := u.Call(t.Context(), ask(paid("openai", "m", "v0")), none)
		if refusalOf(t, err); len(w.said) != 1+channels+returns {
			t.Errorf("%s: %d requests", name, len(w.said))
		}
	}
	u, _, _ := lonely(t, nil, nil)
	if _, err := u.Call(t.Context(), ask(paid("openai", "m", "v1")), none); refusalOf(t, err).Type != "AgentRuntimeError" {
		t.Error(err)
	}
	if _, err := New(Config{Version: "1", HostURL: "http://x", Env: func(string) (string, bool) { return secret, true }}); err == nil {
		t.Error("a gateway without a token was accepted")
	}
}

// The gateway may ask several channels before it answers. It gives each of them
// the time it always had, so the engine does not count.
func TestBilledRequestWaitsForTheGateway(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, _ *http.Request) {
		time.Sleep(100 * time.Millisecond)
		refuse(out, 500, "busy")
	}))
	defer gateway.Close()
	u, _, _ := lonely(t, nil, nil)
	u.HostURL, u.ServiceToken, u.web.anthropicTime = gateway.URL, "service", 20*time.Millisecond
	_, err := u.Call(t.Context(), ask(paid("anthropic", "claude-sonnet-4-5", "v")), none)
	if failure := failureOf(t, err); !strings.Contains(fmt.Sprint(failure), "busy") {
		t.Fatal(failure)
	}
}

// State a vendor returns can only be sent back to the channel that answered,
// which is not the one asked for when the gateway fell back on its own.
func TestStateBelongsToTheChannelThatAnswered(t *testing.T) {
	const answer = `data: {"responseId":"r","candidates":[{"content":{"role":"model","parts":[{"functionCall":{"name":"look","args":{}},"thoughtSignature":"c2ln"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":1,"candidatesTokenCount":1,"totalTokenCount":2}}` + "\n\n"
	signed := func(asked string, served http.Header) string {
		u, _ := gated(t, func(out http.ResponseWriter, _ *http.Request) {
			for name, values := range served {
				out.Header()[name] = values
			}
			out.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(out, answer)
		})
		route := paid("google", "gemini-2.5-flash", "v")
		route.ChannelId = asked
		signature := ""
		_, err := u.Call(t.Context(), ask(route), func(event modelruntime.Event) error {
			if calls, ok := js.AsArray(event.Data); ok && event.Type == "tool_calls" {
				signature = js.AsString(js.AsObject(calls[0]).Get("thoughtSignature"))
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		return signature
	}
	first, second := signed("first", nil), signed("second", nil)
	if first == "" || first == second {
		t.Fatalf("%q and %q", first, second)
	}
	from := func(router, channel string) http.Header {
		return http.Header{"Agent-Runtime-Router-Id": {router}, "Agent-Runtime-Channel-Id": {channel}}
	}
	if got := signed("first", from("r", "second")); got != second {
		t.Errorf("kept as %q, not %q", got, second)
	}
	if got := signed("first", from("other", "first")); got == "" || got == first {
		t.Errorf("another router's channel kept as %q", got)
	}
	// Nothing tells a channel without an id from its neighbours.
	if got := signed("first", from("r", "")); got != "" {
		t.Errorf("an unnamed channel kept %q", got)
	}
}
