package modelclient

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

func TestAddresses(t *testing.T) {
	typed, strict := &policy{deny: linkLocal, allowPrivate: true}, &policy{}
	except := &policy{deny: linkLocal, allow: prefixes([]string{"10.1.0.0/16", "169.254.1.1", "nonsense"})}
	for _, test := range []struct {
		address               string
		typed, strict, except bool
	}{
		{"8.8.8.8", true, true, true}, {"127.0.0.1", true, false, false}, {"10.1.2.3", true, false, true}, {"10.2.2.3", true, false, false},
		{"::ffff:10.1.2.3", true, false, true}, {"::ffff:10.2.2.3", true, false, false}, {"169.254.169.254", false, false, false}, {"169.254.1.1", false, false, true},
		{"::ffff:169.254.169.254", false, false, false}, {"fe80::1", false, false, false}, {"64:ff9b::a9fe:a9fe", false, false, false},
		{"::1", true, false, false}, {"fd00::1", true, false, false}, {"2606:4700::1", true, true, true}, {"2001:db8::1", true, false, false}, {"100.64.0.1", true, false, false},
		{"0.0.0.0", true, false, false}, {"224.0.0.1", true, false, false}, {"192.168.1.1", true, false, false}, {"172.32.0.1", true, true, true},
	} {
		at := netip.MustParseAddr(test.address)
		if typed.allows(at) != test.typed || strict.allows(at) != test.strict || except.allows(at) != test.except {
			t.Errorf("%s: %t %t %t", at, typed.allows(at), strict.allows(at), except.allows(at))
		}
	}
}

// TestTypedEndpoint sends to real sockets on this machine.
func TestTypedEndpoint(t *testing.T) {
	hits := 0
	server := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, _ *http.Request) {
		hits++
		greet(out)
	}))
	defer server.Close()
	call := func(env map[string]string, base string, typed bool) error {
		u := newUpstream(t, Config{}, env)
		u.sleep = func(context.Context, time.Duration) error { return nil }
		fields, options := js.Obj("apiKey", "k", "baseURL", base), ""
		if !typed {
			fields, options = js.Obj("apiKey", "k"), `{"baseURL":"`+base+`"}`
		}
		_, err := u.Call(t.Context(), ask(u.route("openai", options, fields)), none)
		return err
	}
	for _, test := range []struct {
		name  string
		env   map[string]string
		typed bool
		ok    bool
	}{
		{"own machine", nil, true, true},
		{"forbidden", map[string]string{"SSRF_ALLOW_PRIVATE_IP_ADDRESS": "0"}, true, false},
		{"excepted", map[string]string{"SSRF_ALLOW_PRIVATE_IP_ADDRESS": "0", "SSRF_ALLOW_IP_ADDRESS_LIST": "10.0.0.1, 127.0.0.1"}, true, true},
		{"set by the deployment", map[string]string{"SSRF_ALLOW_PRIVATE_IP_ADDRESS": "0"}, false, true},
	} {
		for _, host := range []string{"127.0.0.1", "localhost"} {
			hits = 0
			base := strings.Replace(server.URL, "127.0.0.1", host, 1)
			err := call(test.env, base, test.typed)
			if test.ok && test.name == "excepted" && host == "localhost" && err != nil {
				continue // the name also has ::1 on some machines
			}
			if (err == nil) != test.ok || (hits > 0) != test.ok {
				t.Errorf("%s through %s: %v after %d requests", test.name, host, err, hits)
			}
			if !test.ok {
				failure := failureOf(t, err)
				if hostname := js.AsObject(failure.Detail.Get("error")).Get("hostname"); failure.Type != "ProviderBaseURLBlocked" || hostname != host {
					t.Errorf("%+v", failure)
				}
			}
		}
	}
	if refused := refusalOf(t, call(nil, "ftp://x", true)); refused.Type != "400" {
		t.Errorf("%+v", refused)
	}
}

// What serves strangers sets SSRF_ALLOW_PRIVATE_IP_ADDRESS=0. No address that a
// user names leads to the network of the deployment then: neither an endpoint, to
// any library, nor a link in a message.
func TestADeploymentForStrangers(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer server.Close()
	for setting, want := range map[string]map[string]bool{
		"":  {"endpoint": true, "Azure": true, "link": false, "check of a link": false, "host": true, "vendor": true},
		"1": {"endpoint": true, "Azure": true, "link": true, "check of a link": false, "host": true, "vendor": true},
		"0": {"endpoint": false, "Azure": false, "link": false, "check of a link": false, "host": true, "vendor": true},
	} {
		w := newWeb(func(name string) (string, bool) { return setting, name == "SSRF_ALLOW_PRIVATE_IP_ADDRESS" })
		for name, through := range map[string]http.RoundTripper{
			"endpoint": w.user, "Azure": w.userAzure, "link": w.media, "check of a link": w.mediaHead, "host": w.host.Transport, "vendor": w.open,
		} {
			request, err := http.NewRequestWithContext(t.Context(), http.MethodGet, server.URL, nil)
			if err != nil {
				t.Fatal(err)
			}
			answer, err := through.RoundTrip(request)
			if err == nil {
				answer.Body.Close()
			}
			if _, blocked := blockedHost(err); (err == nil) != want[name] || err != nil && !blocked {
				t.Errorf("%q, %s: %v", setting, name, err)
			}
		}
	}
}

// TestRedirectStaysGuarded follows a redirect from an allowed address to one
// that is not.
func TestRedirectStaysGuarded(t *testing.T) {
	secret := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("the guarded server was asked") }))
	defer secret.Close()
	hits := 0
	open := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, r *http.Request) {
		hits++
		http.Redirect(out, r, "http://0.0.0.0:"+portOf(secret.URL), http.StatusTemporaryRedirect)
	}))
	defer open.Close()
	u := newUpstream(t, Config{}, map[string]string{"SSRF_ALLOW_PRIVATE_IP_ADDRESS": "0", "SSRF_ALLOW_IP_ADDRESS_LIST": "127.0.0.1"})
	_, err := u.Call(t.Context(), ask(u.route("openai", "", js.Obj("apiKey", "k", "baseURL", open.URL))), none)
	if failureOf(t, err).Type != "ProviderBaseURLBlocked" || hits != 1 {
		t.Errorf("%v after %d requests", err, hits)
	}
}

func portOf(address string) string { u, _ := url.Parse(address); return u.Port() }

// TestRebinding lets the check see a public address and the socket another.
func TestRebinding(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer server.Close()
	p := &policy{lookup: func(context.Context, string, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("8.8.8.8")}, nil
	}}
	if err := p.vet(t.Context(), "localhost"); err != nil {
		t.Fatal(err)
	}
	_, err := p.dial(t.Context(), "tcp", "localhost:"+portOf(server.URL))
	if host, blocked := blockedHost(err); !blocked || host != "localhost" {
		t.Errorf("%v", err)
	}
}

func TestProxyChecksTheName(t *testing.T) {
	asked := 0
	proxy := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, _ *http.Request) {
		asked++
		greet(out)
	}))
	defer proxy.Close()
	env := map[string]string{"HTTP_PROXY": proxy.URL, "NODE_USE_ENV_PROXY": "1", "SSRF_ALLOW_PRIVATE_IP_ADDRESS": "0"}
	u := newUpstream(t, Config{}, env)
	_, err := u.Call(t.Context(), ask(u.route("openai", "", js.Obj("apiKey", "k", "baseURL", "http://10.0.0.7/v1"))), none)
	if failureOf(t, err).Type != "ProviderBaseURLBlocked" || asked != 0 {
		t.Errorf("%v after %d requests", err, asked)
	}
	if _, err = u.Call(t.Context(), ask(u.route("openai", "", js.Obj("apiKey", "k", "baseURL", "http://1.1.1.1/v1"))), none); err != nil || asked != 1 {
		t.Errorf("%v after %d requests", err, asked)
	}
	// Node's fetch does not look at the variables by itself.
	delete(env, "NODE_USE_ENV_PROXY")
	request, _ := http.NewRequest(http.MethodGet, "http://1.1.1.1", nil)
	for kind, want := range map[modelruntime.Client]bool{modelruntime.OpenAIClient: false, modelruntime.AzureClient: true} {
		through := newUpstream(t, Config{}, env).web.client(kind, false).Transport.(*http.Transport).Proxy
		if got := through != nil; got != want {
			t.Errorf("client %d uses a proxy: %t", kind, got)
		} else if got {
			if to, _ := through(request); to == nil || to.String() != proxy.URL {
				t.Errorf("proxy %v", to)
			}
		}
	}
}

func TestRedirects(t *testing.T) {
	var last http.Header
	end := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { last = r.Header }))
	defer end.Close()
	start := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, r *http.Request) {
		http.Redirect(out, r, end.URL, http.StatusTemporaryRedirect)
	}))
	defer start.Close()
	w := newUpstream(t, Config{}, nil).web
	for kind, status := range map[modelruntime.Client]int{modelruntime.OpenAIClient: 200, modelruntime.AWSClient: 307, modelruntime.AzureClient: 307} {
		last = nil
		request, _ := http.NewRequest(http.MethodPost, start.URL, strings.NewReader("{}"))
		request.Header.Set("Authorization", "Bearer k")
		request.Header.Set("X-Api-Key", "k")
		answer, err := w.do(t.Context(), w.client(kind, false), kind, request)
		if err != nil {
			t.Fatal(err)
		}
		_ = answer.Body.Close()
		if answer.StatusCode != status || (last != nil) != (status == 200) || last != nil && (last.Get("Authorization") != "" || last.Get("X-Api-Key") != "k") {
			t.Errorf("client %d: %d %v", kind, answer.StatusCode, last)
		}
	}
}

func TestSilence(t *testing.T) {
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/body" {
			_, _ = io.WriteString(out, "start")
			_ = http.NewResponseController(out).Flush()
		}
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer server.Close()
	defer close(release)
	w := newUpstream(t, Config{}, map[string]string{"ANTHROPIC_CLIENT_TIMEOUT": "30"}).web
	request, _ := http.NewRequest(http.MethodGet, server.URL+"/headers?key=sk-secret", nil)
	_, err := w.do(t.Context(), w.client(modelruntime.AnthropicClient, false), modelruntime.AnthropicClient, request)
	if !errors.Is(err, errHeaders) || strings.Contains(err.Error(), "secret") {
		t.Errorf("headers: %v", err)
	}
	request, _ = http.NewRequest(http.MethodGet, "http://127.0.0.1:1/?key=sk-secret", nil)
	if _, err = w.do(t.Context(), w.client(modelruntime.OpenAIClient, false), modelruntime.OpenAIClient, request); err == nil || strings.Contains(err.Error(), "secret") {
		t.Errorf("refused: %v", err)
	}
	request, _ = http.NewRequest(http.MethodGet, server.URL+"/body", nil)
	answer, err := w.do(t.Context(), w.client(modelruntime.OpenAIClient, false), modelruntime.OpenAIClient, request)
	if err != nil {
		t.Fatal(err)
	}
	answer.Body.(*patientBody).limit = 30 * time.Millisecond
	if text, err := io.ReadAll(answer.Body); string(text) != "start" || !errors.Is(err, errIdle) {
		t.Errorf("body: %q %v", text, err)
	}
	_ = answer.Body.Close()
}

// The limit of a silent connection starts anew with every byte.
func TestCommentsKeepTheConnection(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, _ *http.Request) {
		for range 15 {
			_, _ = io.WriteString(out, ": keepalive\n")
			_ = http.NewResponseController(out).Flush()
			time.Sleep(40 * time.Millisecond)
		}
		_, _ = io.WriteString(out, "end")
	}))
	defer server.Close()
	w := newUpstream(t, Config{}, nil).web
	request, _ := http.NewRequest(http.MethodGet, server.URL, nil)
	answer, err := w.do(t.Context(), w.client(modelruntime.OpenAIClient, false), modelruntime.OpenAIClient, request)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = answer.Body.Close() }()
	answer.Body.(*patientBody).limit = 300 * time.Millisecond
	if text, err := io.ReadAll(answer.Body); err != nil || !strings.HasSuffix(string(text), "end") {
		t.Errorf("%q %v", text, err)
	}
}

func TestStoppedMidStream(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, r *http.Request) {
		out.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(out, `data: {"id":"c","choices":[{"index":0,"delta":{"content":"hel"}}]}`+"\n\n")
		_ = http.NewResponseController(out).Flush()
		<-r.Context().Done()
	}))
	defer server.Close()
	u := newUpstream(t, Config{}, nil)
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	route := u.route("openai", `{"baseURL":"`+server.URL+`"}`, js.Obj("apiKey", "k"))
	completion, err := u.Call(ctx, ask(route, &agentruntimev1.ModelRoute{ApiType: "nothing"}), func(modelruntime.Event) error { stop(); return nil })
	if err == nil || completion == nil || completion.Content != "hel" {
		t.Errorf("%v %+v", err, completion)
	}
}

// A server may refuse a Host with a port that fetch leaves out.
func TestTheHostHasNoImpliedPort(t *testing.T) {
	for base, want := range map[string]string{
		"https://Models.test:443": "models.test", "https://models.test": "models.test", "https://models.test:8443": "models.test:8443",
	} {
		u, w, _ := lonely(t, nil, func(out http.ResponseWriter, _ *http.Request) { refuse(out, 400, "invalid request") })
		_, err := u.Call(t.Context(), ask(u.route("ollama", "", js.Obj("baseURL", base))), none)
		failureOf(t, err)
		if w.said[0].host != want {
			t.Errorf("%s is asked as %s, want %s", base, w.said[0].host, want)
		}
	}
}

// A watch ends a silence later than a connection would, so it has to be the only one.
func TestWatchedRequestHasOnlyTheWatch(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer server.Close()
	w := newUpstream(t, Config{}, nil).web
	for _, kind := range []modelruntime.Client{modelruntime.OpenAIClient, modelruntime.AnthropicClient} {
		for watched, want := range map[bool]time.Duration{false: idleTime, true: 0} {
			ctx := t.Context()
			if watched {
				ctx = context.WithValue(ctx, watchedKey{}, true)
			}
			if limit := w.headerLimit(ctx, kind); watched && limit != requestTime || !watched && limit >= requestTime {
				t.Errorf("client %d, watched %v: headers within %s", kind, watched, limit)
			}
			request, _ := http.NewRequest(http.MethodGet, server.URL, nil)
			answer, err := w.do(ctx, w.client(kind, false), kind, request)
			if err != nil {
				t.Fatal(err)
			}
			_ = answer.Body.Close()
			if idle := answer.Body.(*patientBody).limit; idle != want {
				t.Errorf("client %d, watched %v: silence of %s", kind, watched, idle)
			}
		}
	}
	// A configured time stays, also when it is the same as one of the defaults.
	for configured, want := range map[string]time.Duration{
		"60000": time.Minute, "295000": anthropicTime, "300000": headerTime, "soon": requestTime,
	} {
		w := newUpstream(t, Config{}, map[string]string{"ANTHROPIC_CLIENT_TIMEOUT": configured}).web
		if limit := w.headerLimit(context.WithValue(t.Context(), watchedKey{}, true), modelruntime.AnthropicClient); limit != want {
			t.Errorf("configured %s: %s", configured, limit)
		}
	}
}
