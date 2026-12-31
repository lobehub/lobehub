package worker

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1/agentruntimev1connect"
	"github.com/lobehub/lobehub/go/internal/agentgateway"
	"github.com/lobehub/lobehub/go/internal/agentruntime/rpc"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
	"github.com/lobehub/lobehub/go/pkg/access"
	"github.com/lobehub/lobehub/go/pkg/mtls"
	"github.com/lobehub/lobehub/go/pkg/mtls/mtlstest"
)

// papers are the certificates of the services in one environment.
type papers struct {
	t     *testing.T
	roots []*mtlstest.CA
	dirs  map[string]string
	held  map[string]*mtls.Certificate
}

func newPapers(t *testing.T) *papers {
	return &papers{t, []*mtlstest.CA{mtlstest.NewCA(t)}, map[string]string{}, map[string]*mtls.Certificate{}}
}

func (p *papers) of(name string) *mtls.Certificate {
	p.t.Helper()
	if p.held[name] == nil {
		p.dirs[name] = p.t.TempDir()
		mtlstest.Write(p.t, p.dirs[name], p.roots[0].Production(p.t, name), p.roots...)
		it, err := mtls.Open(p.dirs[name])
		ok(p.t, err)
		p.held[name] = it
	}
	return p.held[name]
}

// renew gives everyone a new certificate, of a root that is new as well.
func (p *papers) renew() {
	p.roots = append([]*mtlstest.CA{mtlstest.NewCA(p.t)}, p.roots...)
	for name, it := range p.held {
		mtlstest.Write(p.t, p.dirs[name], p.roots[0].Production(p.t, name), p.roots...)
		if changed, err := it.Reload(); err != nil || !changed {
			p.t.Errorf("%s: changed %v, %v", name, changed, err)
		}
	}
}

// Written out, not taken from the code: a changed line has to be meant.
func TestWhoMayCallAWorker(t *testing.T) {
	want := access.Table{"lobehub.internal.v1.AccessService/GetAccessTable": {"*"}}
	for _, method := range []string{"Start", "Signal", "GetView", "EstimateContext", "AttachTrace", "Purge"} {
		want["lobehub.agentruntime.v1.TurnService/"+method] = []string{"lobehub"}
	}
	if !reflect.DeepEqual(rpc.Access, want) {
		t.Errorf("got %v", rpc.Access)
	}
	mux := http.NewServeMux()
	rpc.New(rpc.Config{}).Register(mux)
	mux.Handle(rpc.Access.Handler(access.Service{}))
	ok(t, rpc.Access.Check(mux))
}

// What the deployment sets, and what is wrong with less.
func TestWhatACertificateReplaces(t *testing.T) {
	good := Config{
		Certificate: newPapers(t).of("agent-runtime"), Slots: 1,
		RPCURL: "https://rpc.test", GatewayURL: "https://gate.test",
	}
	ok(t, good.check())
	tokens := func(c *Config) {
		c.HostURL, c.ServiceToken = "http://host", strings.Repeat("a", 32)
		c.RPCToken, c.GatewayToken = strings.Repeat("b", 32), strings.Repeat("c", 32)
	}
	for name, test := range map[string]struct {
		change func(*Config)
		want   string
	}{
		"no certificate":           {func(c *Config) { c.Certificate = nil }, "service URL"},
		"both":                     {tokens, ""},
		"tokens for http":          {func(c *Config) { tokens(c); c.RPCURL, c.GatewayURL = "http://rpc", "http://gate" }, ""},
		"no token for the host":    {func(c *Config) { c.RPCURL, c.HostURL = "http://rpc", "http://host" }, "AGENT_RUNTIME_SERVICE_TOKEN"},
		"no token for the gateway": {func(c *Config) { c.GatewayURL = "http://gate" }, "AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN"},
		"a short token":            {func(c *Config) { c.ServiceToken = "short" }, "AGENT_RUNTIME_SERVICE_TOKEN"},
		"one token":                {func(c *Config) { tokens(c); c.GatewayToken = c.RPCToken }, "AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN"},
	} {
		c := good
		test.change(&c)
		if err := c.check(); (err == nil) != (test.want == "") || err != nil && !strings.Contains(err.Error(), test.want) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// certified gives the worker, the gateway and LobeHub Server certificates. What
// tokens the worker still has, it shows to nobody.
func (l *lobehub) certified(p *papers, model http.HandlerFunc) {
	l.t.Helper()
	l.config.Certificate = p.of("agent-runtime")
	gate, err := agentgateway.New(agentgateway.Config{Certificate: p.of("agent-runtime-gateway"), Keys: testticket.Keys(), AllowedOrigins: []string{"https://lobehub.test"}})
	ok(l.t, err)
	l.t.Cleanup(func() { _ = gate.Close() })
	open := httptest.NewServer(gate.Public())
	l.t.Cleanup(open.Close)
	l.gate = open.URL
	l.config.GatewayURL = mtlstest.Serve(l.t, p.of("agent-runtime-gateway").Listener, l.marked(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if sent := r.Header.Get("Authorization"); sent != "" {
			l.t.Errorf("%s with %q", r.URL.Path, sent)
		}
		gate.Internal().ServeHTTP(w, r)
	})))

	host := p.of("lobehub")
	mux := http.NewServeMux()
	mux.Handle(agentruntimev1connect.NewHostServiceHandler(l))
	mux.HandleFunc("POST /internal/llm/{protocol}", model)
	l.config.RPCURL = mtlstest.Serve(l.t, host.Listener, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if name, sent := host.Caller(r), r.Header.Get("Authorization"); name != "agent-runtime" || sent != "" {
			l.t.Errorf("%s by %q with %q", r.URL.Path, name, sent)
		}
		mux.ServeHTTP(w, r)
	}))
}

// All four connections of a turn, which goes on while every certificate and the
// root are replaced.
func TestATurnWithCertificatesOnly(t *testing.T) {
	t.Run("without tokens", func(t *testing.T) {
		l := newLobehub(t)
		l.config.HostURL, l.config.ServiceToken, l.config.RPCToken, l.config.GatewayToken = "", "", "", ""
		turnWithCertificates(t, l)
	})
	t.Run("next to tokens", func(t *testing.T) { turnWithCertificates(t, newLobehub(t)) })
}

func turnWithCertificates(t *testing.T, l *lobehub) {
	p := newPapers(t)
	var protocols []string
	l.certified(p, func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		l.mu.Lock()
		l.bodies, protocols = append(l.bodies, string(body)), append(protocols, r.PathValue("protocol"))
		n := len(l.bodies)
		l.mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		if n == 1 {
			send(w, `"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"math____add____builtin","arguments":"{}"}}]}`)
			p.renew()
			send(w, `"delta":{},"finish_reason":"tool_calls"`)
		} else {
			send(w, `"delta":{"content":"It is "}`)
			p.renew()
			send(w, `"delta":{"content":"42."}`, `"delta":{},"finish_reason":"stop"`)
		}
		finish(w)
	})
	main := p.of("lobehub")

	n, err := New(l.config)
	ok(t, err)
	done := make(chan struct{})
	ctx, cancel := context.WithCancel(context.Background())
	go func() { defer close(done); n.Run(ctx, func() {}) }()
	t.Cleanup(func() { cancel(); <-done; ok(t, n.Close()) })
	address := mtlstest.Serve(t, l.config.Certificate.Listener, n.Internal())
	client := agentruntimev1connect.NewTurnServiceClient(&http.Client{Transport: main.Transport()}, address)

	kinds := l.watch()
	request := l.request()
	request.Route.Billed = true
	_, err = client.Start(t.Context(), request)
	ok(t, err)
	if f := l.finished(); f.GetStatus() != "done" {
		t.Fatal(f)
	}
	if seen := <-kinds; len(seen) == 0 || seen[len(seen)-1] != "agent_runtime_end" {
		t.Errorf("the browser saw %v", seen)
	}
	tools := len(l.received().calls)
	l.mu.Lock()
	asked := slices.Clone(protocols)
	l.mu.Unlock()
	if tools != 1 || len(asked) != 2 {
		t.Errorf("%d tools, requests %v", tools, asked)
	}
	if text := l.read(`SELECT content FROM messages WHERE role = 'assistant' AND content LIKE 'It is%'`); text != "It is 42." {
		t.Error(text)
	}

	// Nobody else gets in, also not with the certificate of a neighbour.
	post := func(certificate *mtls.Certificate, method string) (int, string) {
		t.Helper()
		r, _ := http.NewRequestWithContext(t.Context(), http.MethodPost, address+"/"+method, strings.NewReader("{}"))
		r.Header.Set("Content-Type", "application/json")
		reply, err := (&http.Client{Transport: certificate.Transport(), Timeout: 5 * time.Second}).Do(r)
		ok(t, err)
		defer reply.Body.Close()
		body, _ := io.ReadAll(reply.Body)
		return reply.StatusCode, string(body)
	}
	for _, name := range []string{"agent-runtime-gateway", "operator", "agent-runtime"} {
		if code, _ := post(p.of(name), "lobehub.agentruntime.v1.TurnService/GetView"); code != 403 {
			t.Errorf("%s: %d", name, code)
		}
	}
	code, body := post(p.of("operator"), access.GetAccessTable)
	var table struct{ Service, Environment, Version string }
	if ok(t, json.Unmarshal([]byte(body), &table)); code != 200 || table.Service != "agent-runtime" || table.Environment != "production" || table.Version != "2.1.0" {
		t.Error(code, body)
	}

	if l.config.ServiceToken != "" {
		return
	}
	// Without tokens the port for them opens to nobody.
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/lobehub.agentruntime.v1.TurnService/GetView", strings.NewReader("{}"))
	r.Header.Set("Authorization", "Bearer ")
	if n.Handler().ServeHTTP(w, r); w.Code != 401 {
		t.Error(w.Code)
	}
}
