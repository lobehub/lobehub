package modelclient

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// said is one request the world got.
type said struct {
	host, path string
	header     http.Header
	body       string
}

// world answers for every host on the internet.
type world struct {
	mu      sync.Mutex
	said    []said
	answers http.HandlerFunc
}

func (w *world) RoundTrip(request *http.Request) (*http.Response, error) {
	body := []byte{}
	if request.Body != nil {
		body, _ = io.ReadAll(request.Body)
	}
	w.mu.Lock()
	w.said = append(w.said, said{request.URL.Host, request.URL.RequestURI(), request.Header.Clone(), string(body)})
	w.mu.Unlock()
	if err := request.Context().Err(); err != nil {
		return nil, err
	}
	request.Body = io.NopCloser(strings.NewReader(string(body)))
	out := httptest.NewRecorder()
	w.answers(out, request)
	if out.Code == 599 {
		return nil, errors.New("read tcp: connection reset by a machine")
	}
	answer := out.Result()
	answer.Request = request
	return answer, nil
}

func (w *world) hosts() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	var out []string
	for _, s := range w.said {
		out = append(out, s.host)
	}
	return strings.Join(out, " ")
}

const secret = "ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA="

// lonely is an Upstream whose network is a world and who never waits.
func lonely(t *testing.T, env map[string]string, answers http.HandlerFunc) (*Upstream, *world, *[]time.Duration) {
	t.Helper()
	u := newUpstream(t, Config{}, env)
	w := &world{answers: answers}
	u.web.open, u.web.azure, u.web.user, u.web.userAzure = w, w, w, w
	u.web.media, u.web.mediaHead = w, w
	waits := &[]time.Duration{}
	u.sleep = func(ctx context.Context, wait time.Duration) error {
		*waits = append(*waits, wait)
		return ctx.Err()
	}
	return u, w, waits
}

func newUpstream(t *testing.T, c Config, env map[string]string) *Upstream {
	t.Helper()
	c.Version, c.Log = "2.1.0", slog.New(slog.DiscardHandler)
	c.Env = func(name string) (string, bool) {
		if name == "KEY_VAULTS_SECRET" {
			return secret, true
		}
		value, set := env[name]
		return value, set
	}
	u, err := New(c)
	if err != nil {
		t.Fatal(err)
	}
	return u
}

func (u *Upstream) route(apiType, options string, credential *js.Object) *agentruntimev1.ModelRoute {
	route := &agentruntimev1.ModelRoute{Provider: apiType, Model: "m", ApiType: apiType, OptionsJson: options}
	if credential != nil {
		route.Credential = &agentruntimev1.Credential{Sealed: []byte(u.vault.seal(credential))}
	}
	return route
}

func ask(route *agentruntimev1.ModelRoute, fallbacks ...*agentruntimev1.ModelRoute) *engine.Request {
	return &engine.Request{
		Turn: "op_1", LLMCall: "call_1", Route: route, Attempt: 1, MaxAttempts: 3, StartedAt: time.Now(),
		Start: &agentruntimev1.StartRequest{
			TurnId: "op_1", Route: route, Fallbacks: fallbacks, Scope: &agentruntimev1.TurnScope{UserId: "user_1", TopicId: "tpc_1", Trigger: "chat"},
		},
		Payload: js.Obj("messages", []any{js.Obj("content", "hi", "role", "user")}, "model", route.GetModel(), "stream", true),
	}
}

func none(modelruntime.Event) error { return nil }

const greeting = `data: {"id":"c","choices":[{"index":0,"delta":{"content":"hello"},"finish_reason":"stop"}]}` + "\n\ndata: [DONE]\n\n"

func greet(out http.ResponseWriter) {
	out.Header().Set("Content-Type", "text/event-stream")
	_, _ = io.WriteString(out, greeting)
}

func refuse(out http.ResponseWriter, status int, message string) {
	out.Header().Set("Content-Type", "application/json")
	out.WriteHeader(status)
	_, _ = fmt.Fprintf(out, `{"error":{"message":%q}}`, message)
}

func failureOf(t *testing.T, err error) *modelruntime.Failure {
	t.Helper()
	var failure *modelruntime.Failure
	if !errors.As(err, &failure) {
		t.Fatalf("got %v, not a failure", err)
	}
	return failure
}

func refusalOf(t *testing.T, err error) *modelruntime.RefusedError {
	t.Helper()
	var refused *modelruntime.RefusedError
	if !errors.As(err, &refused) {
		t.Fatalf("got %v, not a refusal", err)
	}
	return refused
}

func TestCallRepeatsAndReads(t *testing.T) {
	left := 2
	u, w, waits := lonely(t, nil, func(out http.ResponseWriter, _ *http.Request) {
		if left--; left >= 0 {
			refuse(out, 503, "busy")
			return
		}
		greet(out)
	})
	var events []string
	completion, err := u.Call(t.Context(), ask(u.route("openai", `{"defaultHeaders":{"X-Own":"1"}}`, js.Obj("apiKey", "sk-one"))), func(e modelruntime.Event) error {
		events = append(events, e.Type)
		return nil
	})
	if err != nil || completion.Content != "hello" || !slices.Contains(events, "text") {
		t.Fatalf("%v %+v %v", err, completion, events)
	}
	if len(w.said) != 3 || len(*waits) != 2 {
		t.Fatalf("%d requests with waits %v", len(w.said), *waits)
	}
	for i, s := range w.said {
		if s.header.Get("Authorization") != "Bearer sk-one" || s.header.Get("X-Own") != "1" || s.header.Get("X-Stainless-Retry-Count") != fmt.Sprint(i) ||
			s.header.Get("User-Agent") == "" || s.body != w.said[0].body || !strings.Contains(s.body, `"user_1"`) {
			t.Errorf("request %d: %v %s", i, s.header, s.body)
		}
	}
}

// The trace shows what the vendor got.
func TestTheBodyIsToldBeforeItLeaves(t *testing.T) {
	u, w, _ := lonely(t, nil, func(out http.ResponseWriter, r *http.Request) {
		if r.URL.Host == "one" {
			refuse(out, 401, "bad key")
			return
		}
		greet(out)
	})
	key := js.Obj("apiKey", "sk-one")
	request := ask(u.route("openai", `{"baseURL":"https://one/v1"}`, key), u.route("openai", `{"baseURL":"https://two/v1"}`, key))
	var told []string
	request.Sent = func(body []byte) {
		if len(told) != len(w.said) {
			t.Error("told after the request")
		}
		told = append(told, string(body))
	}
	if _, err := u.Call(t.Context(), request, none); err != nil {
		t.Fatal(err)
	}
	if len(told) != 2 || told[0] != w.said[0].body || told[1] != w.said[1].body {
		t.Fatalf("told %q", told)
	}
}

func TestSingleAttempt(t *testing.T) {
	for _, api := range []string{"openai", "anthropic"} {
		u, w, _ := lonely(t, nil, func(out http.ResponseWriter, _ *http.Request) { refuse(out, 429, "busy") })
		_, err := u.Call(t.Context(), ask(u.route(api, `{"maxRetries":0}`, js.Obj("apiKey", "sk-one"))), none)
		if failure := failureOf(t, err); failure.Status != 429 || len(w.said) != 1 {
			t.Errorf("%s: %+v after %d requests", api, failure, len(w.said))
		}
	}
}

func TestNextChannel(t *testing.T) {
	for _, test := range []struct {
		name          string
		first         func(http.ResponseWriter)
		hosts, answer string
	}{
		{"down", func(out http.ResponseWriter) { out.WriteHeader(599) }, "one one one two", "hello"},
		{"refused", func(out http.ResponseWriter) { refuse(out, 401, "bad key") }, "one two", "hello"},
		{"unknown", func(out http.ResponseWriter) { refuse(out, 400, "nothing we know") }, "one two", "hello"},
		{"its own fault", func(out http.ResponseWriter) { refuse(out, 400, "prompt is too long") }, "one", ""},
		{"bad image", func(out http.ResponseWriter) { refuse(out, 400, "Unsupported image format or invalid image data.") }, "one", ""},
		{"google bad image", func(out http.ResponseWriter) { refuse(out, 400, "Invalid image or video input") }, "one", ""},
		{"begun", func(out http.ResponseWriter) {
			_, _ = io.WriteString(out, `data: {"id":"c","choices":[{"index":0,"delta":{"content":"hel"}}]}`+"\n\n"+`data: {"error":{"message":"quota"}}`+"\n\n")
		}, "one", "hel"},
		// Another channel would think just as long.
		{"thought up to the limit", func(out http.ResponseWriter) {
			_, _ = io.WriteString(out, `data: {"id":"c","choices":[{"index":0,"delta":{"content":""},"finish_reason":"length"}]}`+"\n\ndata: [DONE]\n\n")
		}, "one", ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			u, w, _ := lonely(t, nil, func(out http.ResponseWriter, r *http.Request) {
				if r.URL.Host == "one" {
					test.first(out)
				} else {
					greet(out)
				}
			})
			key := js.Obj("apiKey", "sk-one")
			completion, err := u.Call(t.Context(), ask(u.route("openai", `{"baseURL":"https://one/v1"}`, key), u.route("openai", `{"baseURL":"https://two/v1"}`, key)), none)
			if w.hosts() != test.hosts {
				t.Errorf("asked %s", w.hosts())
			}
			if test.answer == "" {
				failureOf(t, err)
			} else if completion == nil || completion.Content != test.answer || (test.name == "begun") != (err != nil) {
				t.Errorf("%v %+v", err, completion)
			}
		})
	}
}

const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

// pictured asks about an image that the vendors have to download.
func pictured(routes ...*agentruntimev1.ModelRoute) *engine.Request {
	request := ask(routes[0], routes[1:]...)
	request.Payload.Set("messages", []any{js.Obj("role", "user", "content", []any{
		js.Obj("type", "text", "text", "look"), js.Obj("type", "image_url", "image_url", js.Obj("url", "https://files/a.png")),
	})})
	return request
}

func sendsPicture(out http.ResponseWriter) {
	data, _ := base64.StdEncoding.DecodeString(pixel)
	out.Header().Set("Content-Type", "image/png")
	_, _ = out.Write(data)
}

// asked tells who got a request, and whether the image was in the body.
func (w *world) asked() string {
	var out []string
	for _, s := range w.said {
		switch {
		case s.host == "files":
		case strings.Contains(s.body, "data:image/png;base64,"+pixel):
			out = append(out, s.host+" inline")
		case strings.Contains(s.body, "https://files/a.png"):
			out = append(out, s.host+" url")
		default:
			out = append(out, s.host+" none")
		}
	}
	return strings.Join(out, ", ")
}

// A channel that cannot download an image gets it in the body, once. The next
// one can reach other places, so it starts with the address again.
func TestImagesTheVendorCannotDownload(t *testing.T) {
	const refused = "Failed to download image from https://files/a.png"
	for name, test := range map[string]struct {
		image         func(http.ResponseWriter)
		one           func(out http.ResponseWriter, body string)
		asked, answer string
	}{
		"inline": {sendsPicture, func(out http.ResponseWriter, body string) {
			if strings.Contains(body, "base64") {
				greet(out)
			} else {
				refuse(out, 400, refused)
			}
		}, "one url, one inline", "hello"},
		"nobody can": {func(out http.ResponseWriter) { out.WriteHeader(404) }, func(out http.ResponseWriter, body string) {
			if strings.Contains(body, "https://files/a.png") {
				refuse(out, 400, refused)
			} else {
				greet(out)
			}
		}, "one url, one none", "hello"},
		"refused twice": {sendsPicture, func(out http.ResponseWriter, _ string) { refuse(out, 400, refused) }, "one url, one inline, two url", "hello"},
		"another fault": {sendsPicture, func(out http.ResponseWriter, _ string) { refuse(out, 401, "bad key") }, "one url, two url", "hello"},
	} {
		t.Run(name, func(t *testing.T) {
			u, w, _ := lonely(t, nil, nil)
			w.answers = func(out http.ResponseWriter, r *http.Request) {
				body, _ := io.ReadAll(r.Body)
				switch r.URL.Host {
				case "files":
					test.image(out)
				case "one":
					test.one(out, string(body))
				default:
					greet(out)
				}
			}
			key := js.Obj("apiKey", "k")
			completion, err := u.Call(t.Context(), pictured(u.route("openai", `{"baseURL":"https://one/v1"}`, key), u.route("openai", `{"baseURL":"https://two/v1"}`, key)), none)
			if err != nil || completion.Content != test.answer {
				t.Fatal(completion, err)
			}
			if got := w.asked(); got != test.asked {
				t.Errorf("asked %s", got)
			}
		})
	}
}

func TestNextChannelNeedsItsOwnKeyAndModel(t *testing.T) {
	u, w, _ := lonely(t, nil, func(out http.ResponseWriter, r *http.Request) {
		if r.URL.Host == "one" {
			refuse(out, 404, "no such model")
		} else {
			greet(out)
		}
	})
	second := u.route("openai", `{"baseURL":"https://two/v1"}`, js.Obj("apiKey", "sk-two"))
	second.Model = "m-2"
	if _, err := u.Call(t.Context(), ask(u.route("openai", `{"baseURL":"https://one/v1"}`, js.Obj("apiKey", "sk-one")), second), none); err != nil {
		t.Fatal(err)
	}
	if last := w.said[1]; last.header.Get("Authorization") != "Bearer sk-two" || !strings.Contains(last.body, `"model":"m-2"`) {
		t.Errorf("%v %s", last.header, last.body)
	}
	// Without a key there is no runtime, and TypeScript looks no further.
	w.said = nil
	_, err := u.Call(t.Context(), ask(u.route("openai", "", js.Obj()), second), none)
	if refused := refusalOf(t, err); refused.Type != "InvalidProviderAPIKey" || len(w.said) != 0 {
		t.Errorf("%+v after %d requests", refused, len(w.said))
	}
	// A summary written by another model does not go to the channels of the turn.
	request := ask(u.route("openai", `{"baseURL":"https://one/v1"}`, js.Obj("apiKey", "sk-one")), second)
	request.Route = u.route("openai", `{"baseURL":"https://one/v1"}`, js.Obj("apiKey", "sk-one"))
	if _, err := u.Call(t.Context(), request, none); err == nil || w.hosts() != "one" {
		t.Errorf("%v from %s", err, w.hosts())
	}
}

func TestAudioOnlyWhereItIsHeard(t *testing.T) {
	audio := js.Obj("messages", []any{js.Obj("content", []any{js.Obj("type", "audio_url")}, "role", "user")})
	deaf, first, second := &agentruntimev1.ModelRoute{ApiType: "deepseek"}, &agentruntimev1.ModelRoute{ApiType: "google"}, &agentruntimev1.ModelRoute{ApiType: "openai"}
	request := &engine.Request{Route: deaf, Start: &agentruntimev1.StartRequest{Route: deaf, Fallbacks: []*agentruntimev1.ModelRoute{first, deaf, second}}, Payload: audio}
	if got := routes(request); !slices.Equal(got, []*agentruntimev1.ModelRoute{first, second}) {
		t.Errorf("%v", got)
	}
	request.Payload = js.Obj()
	if got := routes(request); len(got) != 4 {
		t.Errorf("%v", got)
	}
}

func TestCopilotAccount(t *testing.T) {
	tokens := 0
	u, w, waits := lonely(t, nil, func(out http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/copilot_internal/v2/token":
			tokens++
			_, _ = fmt.Fprintf(out, `{"token":"t%d","expires_at":%d}`, tokens, time.Now().Add(time.Hour).Unix())
		case r.Header.Get("Authorization") == "Bearer t1":
			refuse(out, 401, "expired")
		default:
			greet(out)
		}
	})
	route := u.route("githubcopilot", "", js.Obj("githubToken", "gho_1"))
	route.Model = "gpt-4.1"
	for range 2 {
		if completion, err := u.Call(t.Context(), ask(route), none); err != nil || completion.Content != "hello" {
			t.Fatal(completion, err)
		}
	}
	// One exchange, a refusal, another exchange, and then the token is shared.
	if tokens != 2 || len(w.said) != 5 || len(*waits) != 1 {
		t.Errorf("%d tokens, %s, waits %v", tokens, w.hosts(), *waits)
	}
	_, err := u.Call(t.Context(), ask(u.route("githubcopilot", "", js.Obj())), none)
	if refusalOf(t, err).Type != "InvalidGithubCopilotToken" {
		t.Error(err)
	}
}

func TestBedrockSignsEveryAttempt(t *testing.T) {
	u, w, _ := lonely(t, nil, func(out http.ResponseWriter, _ *http.Request) { refuse(out, 503, "busy") })
	at := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	u.Now = func() time.Time { at = at.Add(time.Minute); return at }
	route := u.route("bedrock", `{"region":"us-east-1"}`, js.Obj("awsAccessKeyId", "AKFAKE", "awsSecretAccessKey", "shh", "awsSessionToken", "tok"))
	route.Model = "us.anthropic.claude-sonnet-4-20250514-v1:0"
	_, err := u.Call(t.Context(), ask(route), none)
	failureOf(t, err)
	if len(w.said) != 3 {
		t.Fatalf("%d requests", len(w.said))
	}
	seen := map[string]bool{}
	for i, s := range w.said {
		seen[s.header.Get("Authorization")] = true
		if s.header.Get("Amz-Sdk-Request") != fmt.Sprintf("attempt=%d; max=3", i+1) || s.header.Get("X-Amz-Security-Token") != "tok" ||
			s.header.Get("Amz-Sdk-Invocation-Id") != w.said[0].header.Get("Amz-Sdk-Invocation-Id") {
			t.Errorf("%v", s.header)
		}
	}
	if len(seen) != 3 {
		t.Errorf("%d signatures", len(seen))
	}
	_, err = u.Call(t.Context(), ask(u.route("bedrock", `{"region":"us-east-1"}`, js.Obj("awsAccessKeyId", "AKFAKE"))), none)
	if refusalOf(t, err).Type != "InvalidBedrockCredentials" {
		t.Error(err)
	}
	// A Bedrock key needs no signature.
	w.said = nil
	route = u.route("bedrock", `{"region":"us-east-1"}`, js.Obj("apiKey", "bedrock-key"))
	route.Model = "us.anthropic.claude-sonnet-4-20250514-v1:0"
	_, _ = u.Call(t.Context(), ask(route), none)
	if w.said[0].header.Get("Authorization") != "Bearer bedrock-key" {
		t.Errorf("%v", w.said[0].header)
	}
}

func TestErrorsKeepSecrets(t *testing.T) {
	const key = "sk-very-secret"
	account := `{"type":"service_account","client_email":"a@b","project_id":"p","private_key":"` + key + `"}`
	for _, api := range []string{"openai", "anthropic", "google", "bedrock", "azure", "azureopenai", "ollama", "cloudflare", "huggingface", "vertexai", "githubcopilot", "newapi", "router"} {
		for _, status := range []int{500, 599, 0} {
			base := "https://x.example"
			if status == 0 {
				base += "/%zz"
			}
			u, _, _ := lonely(t, nil, func(out http.ResponseWriter, _ *http.Request) { out.WriteHeader(max(status, 500)) })
			fields := js.Obj("apiKey", key, "awsAccessKeyId", key, "awsSecretAccessKey", key, "githubToken", key)
			if api == "vertexai" {
				fields.Set("apiKey", account)
			}
			_, err := u.Call(t.Context(), ask(u.route(api, `{"baseURL":"`+base+`","region":"us-east-1"}`, fields)), none)
			if err == nil || strings.Contains(fmt.Sprintf("%v %+v", err, err), key) {
				t.Errorf("%s: %v", api, err)
			}
			var failure *modelruntime.Failure
			if errors.As(err, &failure) && strings.Contains(string(js.Stringify(failure.Detail)), key) {
				t.Errorf("%s: %s", api, js.Stringify(failure.Detail))
			}
		}
	}
	u, _, _ := lonely(t, nil, nil)
	route := u.route("openai", "", nil)
	route.Credential = &agentruntimev1.Credential{Sealed: []byte("aa:bb:" + base64.StdEncoding.EncodeToString([]byte(key)))}
	if _, err := u.Call(t.Context(), ask(route), none); refusalOf(t, err).Type != "InvalidProviderAPIKey" {
		t.Error(err)
	}
}

func TestSeveralKeys(t *testing.T) {
	u, _, _ := lonely(t, map[string]string{"API_KEY_SELECT_MODE": "turn"}, nil)
	var got []string
	for range 4 {
		got = append(got, u.pick("a,b, ,c"))
	}
	if strings.Join(got, "") != "abca" {
		t.Errorf("in turn: %v", got)
	}
	u, _, _ = lonely(t, nil, nil)
	seen := map[string]bool{}
	for range 200 {
		seen[u.pick("a,b")] = true
	}
	if len(seen) != 2 || u.pick("") != "" || u.pick("only") != "only" {
		t.Errorf("at random: %v", seen)
	}
}

func TestStoppedCall(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	u, w, _ := lonely(t, nil, func(out http.ResponseWriter, _ *http.Request) {
		cancel()
		refuse(out, 503, "busy")
	})
	key := js.Obj("apiKey", "k")
	if _, err := u.Call(ctx, ask(u.route("openai", "", key), u.route("openai", "", key)), none); !errors.Is(err, context.Canceled) || len(w.said) != 1 {
		t.Errorf("%v after %d requests", err, len(w.said))
	}
}

func TestRewritesAndOptions(t *testing.T) {
	for text, ok := range map[string]bool{
		"": true, `{}`: true, `{"metadataUserId":"x"}`: true, `{"metadataUserId":null}`: true, `{"metadataUserId":3}`: false,
		`{"bodyDefaults":[{"path":"/a","key":"b","value":{}}]}`: true, `{"bodyDefaults":{}}`: false, `{"bodyDefaults":[{"path":"/a","key":"b"}]}`: false,
		`{"bodyDefaults":[{"path":"/a","key":"b","value":{},"more":1}]}`: false, `{"somethingNew":true}`: false, `[]`: false, `{`: false,
	} {
		if _, err := parseRewrites(text); (err == nil) != ok {
			t.Errorf("%s gave %v", text, err)
		}
	}
	u, w, _ := lonely(t, nil, func(out http.ResponseWriter, _ *http.Request) { greet(out) })
	route := u.route("openai", "", js.Obj("apiKey", "k"))
	route.RewritesJson = `{"somethingNew":true}`
	_, err := u.Call(t.Context(), ask(route), none)
	if refused := refusalOf(t, err); !strings.Contains(refused.Message, "somethingNew") || len(w.said) != 0 {
		t.Error(err)
	}
}

func TestRuntimeNames(t *testing.T) {
	u, _, _ := lonely(t, nil, nil)
	for _, test := range [][3]string{{"my-own", "newapi", "newapi"}, {"azure", "azureopenai", "azure"}, {"azureai", "azure", "azureai"}, {"lobehub", "anthropic", "lobehub"}} {
		route := u.route(test[1], "", js.Obj("apiKey", "k"))
		route.Provider = test[0]
		ch, err := u.prepare(t.Context(), ask(route), route)
		if err != nil || ch.call.Route.Provider != test[2] || ch.call.Options.SessionID == "" || ch.call.Options.TopicID != "tpc_1" {
			t.Errorf("%v: %v %+v", test, err, ch)
		}
	}
}

// Google credentials of the deployment may be of any type, or the ones around
// the process. Those of a user are service accounts.
func TestVertexCredentials(t *testing.T) {
	const person = `{"type":"authorized_user","client_id":"c","client_secret":"s","refresh_token":"fresh"}`
	file := filepath.Join(t.TempDir(), "google.json")
	if err := os.WriteFile(file, []byte(person), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GOOGLE_APPLICATION_CREDENTIALS", file)
	for name, c := range map[string]struct{ key, options, refused string }{
		"the deployment's own":     {key: person, options: `{"project":"p","deploymentCredential":true}`},
		"around the process":       {options: `{"project":"p","deploymentCredential":true}`},
		"a user without a key":     {options: `{"project":"p"}`, refused: "InvalidProviderAPIKey"},
		"a user with another type": {key: person, options: `{"project":"p"}`, refused: "InvalidVertexCredentials"},
		"an unsafe region":         {options: `{"project":"p","location":"evil.example/","deploymentCredential":true}`, refused: "InvalidVertexCredentials"},
	} {
		t.Run(name, func(t *testing.T) {
			u, w, _ := lonely(t, nil, func(out http.ResponseWriter, r *http.Request) {
				if r.URL.Host == "oauth2.googleapis.com" {
					out.Header().Set("Content-Type", "application/json")
					_, _ = io.WriteString(out, `{"access_token":"ya29","expires_in":3600,"token_type":"Bearer"}`)
					return
				}
				out.Header().Set("Content-Type", "text/event-stream")
				_, _ = io.WriteString(out, `data: {"candidates":[{"content":{"role":"model","parts":[{"text":"hello"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":1,"candidatesTokenCount":1,"totalTokenCount":2}}`+"\n\n")
			})
			u.googleClient = &http.Client{Transport: w}
			route := u.route("vertexai", c.options, js.Obj("apiKey", c.key))
			for range 2 {
				completion, err := u.Call(context.Background(), ask(route), none)
				if c.refused != "" {
					if got := refusalOf(t, err).Type; got != c.refused || len(w.said) > 0 {
						t.Fatal(got, w.hosts())
					}
					return
				}
				if err != nil || completion.Content != "hello" {
					t.Fatal(completion, err)
				}
			}
			// The token is kept.
			if w.hosts() != "oauth2.googleapis.com aiplatform.googleapis.com aiplatform.googleapis.com" {
				t.Fatal(w.hosts())
			}
			if got := w.said[1].header.Get("Authorization"); got != "Bearer ya29" {
				t.Fatal(got)
			}
		})
	}
}
