package agentgateway

import (
	"crypto/rand"
	"maps"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/bridge"
	"github.com/lobehub/lobehub/go/internal/devicegateway"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
	"github.com/lobehub/lobehub/go/pkg/access"
	"github.com/lobehub/lobehub/go/pkg/mtls"
	"github.com/lobehub/lobehub/go/pkg/mtls/mtlstest"
)

func secretOf(name string) string { return name + "-" + rand.Text() + rand.Text() }

// certified has a certificate for every service.
type certified struct {
	t  *testing.T
	ca *mtlstest.CA
}

func (c certified) of(leaf mtlstest.Leaf) *mtls.Certificate {
	c.t.Helper()
	dir := c.t.TempDir()
	mtlstest.Write(c.t, dir, leaf, c.ca)
	it, err := mtls.Open(dir)
	if err != nil {
		c.t.Fatal(err)
	}
	return it
}

func (c certified) service(name string) *mtls.Certificate { return c.of(c.ca.Production(c.t, name)) }

func bridged(role string) *bridge.Config {
	return &bridge.Config{Role: role, URL: "ws://127.0.0.1:1", Token: secretOf(role), Version: 1}
}

// The gateway that serves devices itself, and the one that has others for that.
func kinds(t *testing.T) map[string]Config {
	return map[string]Config{
		"on its own":      {},
		"serves devices":  {ServiceToken: secretOf("service"), ReceiptToken: secretOf("receipt"), HostURL: "http://127.0.0.1:1", CheckpointRedisURL: testredis.URL(t), DeploymentID: rand.Text()},
		"with two others": {AgentBridge: bridged("agent"), DeviceBridge: bridged("device")},
	}
}

// Written out, not taken from the code: a changed line has to be meant.
func TestWhoMayCallAGateway(t *testing.T) {
	always := access.Table{
		"lobehub.internal.v1.AccessService/GetAccessTable": {"*"},
		"GET /internal/v1/route":                           {"agent-runtime"},
		"GET /internal/v1/publish":                         {"agent-runtime"},
		"POST /internal/v1/revoke":                         {},
	}
	devices := access.Table{"GET /internal/v1/device": {"agent-runtime"}}
	online := access.Table{"POST /internal/v1/devices/presence": {"lobehub"}}
	want := map[string][]access.Table{
		"on its own": {always}, "serves devices": {always, devices, online}, "with two others": {always, devices},
	}
	certificates := certified{t, mtlstest.NewCA(t)}
	every := access.Table{}
	for name, cfg := range kinds(t) {
		expected := access.Table{}
		for _, lines := range want[name] {
			maps.Copy(expected, lines)
			maps.Copy(every, lines)
		}
		cfg.Keys, cfg.Certificate = testticket.Keys(), certificates.service("agent-runtime-gateway")
		s, err := New(cfg)
		if err != nil {
			t.Fatal(name, err)
		}
		defer s.Close()
		if !reflect.DeepEqual(s.internal.table, expected) {
			t.Errorf("%s: %v, want %v", name, s.internal.table, expected)
		}
		// What the table says is there.
		for line := range expected {
			method, path, isRoute := strings.Cut(line, " ")
			if !isRoute {
				method, path = http.MethodPost, "/"+line
			}
			if _, found := s.internal.mux.Handler(httptest.NewRequest(method, path, nil)); found == "" {
				t.Errorf("%s: nobody answers %s", name, line)
			}
		}
	}
	if !reflect.DeepEqual(every, callers) {
		t.Errorf("the table has lines that no gateway serves: %v", callers)
	}
	defer func() {
		if recover() == nil {
			t.Error("a route was added that nobody has decided on")
		}
	}()
	newServices().HandleFunc("GET /internal/v1/new", nil)
}

// ask returns the status of an empty request.
func ask(t *testing.T, client *http.Client, base, line string, header http.Header) int {
	t.Helper()
	method, path, isRoute := strings.Cut(line, " ")
	if !isRoute {
		method, path = http.MethodPost, "/"+line
	}
	r, err := http.NewRequestWithContext(t.Context(), method, base+path, strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	r.Header = header.Clone()
	if r.Header == nil {
		r.Header = http.Header{}
	}
	r.Header.Set("Content-Type", "application/json")
	reply, err := client.Do(r)
	if err != nil {
		t.Log(line, err)
		return 0
	}
	reply.Body.Close()
	return reply.StatusCode
}

func TestACertificateDecidesWhatMayBeCalled(t *testing.T) {
	certificates := certified{t, mtlstest.NewCA(t)}
	cfg := kinds(t)["serves devices"]
	cfg.Keys, cfg.Certificate = testticket.Keys(), certificates.service("agent-runtime-gateway")
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	inside := mtlstest.Serve(t, cfg.Certificate.Listener, s.Internal())
	outside := httptest.NewServer(s)
	defer outside.Close()

	services := map[string]*mtls.Certificate{}
	for _, name := range []string{"agent-runtime", "lobehub", "operator", "oidc"} {
		services[name] = certificates.service(name)
	}
	staging := certificates.of(certificates.ca.Issue(t, time.Now().Add(time.Hour), "spiffe://staging.lobehub.internal/agent-runtime"))
	stranger := certified{t, mtlstest.NewCA(t)}.service("agent-runtime")
	tokens := map[string]string{"agent-runtime": cfg.ServiceToken, "lobehub": cfg.ReceiptToken}
	for line, allowed := range callers {
		for name, certificate := range services {
			may := false
			for _, it := range allowed {
				may = may || it == name || it == access.AnyService
			}
			// A token does not help on this port, nor hurt.
			got := ask(t, &http.Client{Transport: certificate.Transport()}, inside, line, http.Header{"Authorization": {"Bearer " + cfg.ServiceToken}})
			if refused := got == 401 || got == 403 || got == 404 || got == 0; refused == may {
				t.Errorf("%s with the certificate of %s: %d", line, name, got)
			}
			if token, has := tokens[name]; has {
				got := ask(t, http.DefaultClient, outside.URL, line, http.Header{"Authorization": {"Bearer " + token}})
				if refused := got == 401 || got == 403 || got == 404; refused == may {
					t.Errorf("%s with the token of %s: %d", line, name, got)
				}
			}
		}
		if got := ask(t, &http.Client{Transport: staging.Transport()}, inside, line, nil); got != 401 {
			t.Errorf("%s from staging: %d", line, got)
		}
		if got := ask(t, &http.Client{Transport: stranger.Transport()}, inside, line, nil); got != 0 {
			t.Errorf("%s with a certificate that nobody trusts: %d", line, got)
		}
		for who, header := range map[string]http.Header{
			"nobody":        {},
			"a stranger":    {"Authorization": {"Bearer " + secretOf("other")}},
			"a client":      {"Authorization": {"Bearer " + testticket.Browser(t, "owner")}},
			"a web page":    {"Authorization": {"Bearer " + cfg.ServiceToken}, "Origin": {"https://elsewhere.example"}},
			"half a header": {"Authorization": {cfg.ServiceToken}},
			"no token":      {"Authorization": {"Bearer "}},
		} {
			if got := ask(t, http.DefaultClient, outside.URL, line, header); got != 401 {
				t.Errorf("%s by %s: %d", line, who, got)
			}
		}
	}
	if got := ask(t, &http.Client{Transport: services["agent-runtime"].Transport()}, inside, "GET /v2/ws", nil); got != 404 {
		t.Errorf("clients are served on the port for services: %d", got)
	}
}

func TestWhatACertificateReplaces(t *testing.T) {
	certificates := certified{t, mtlstest.NewCA(t)}
	base := Config{Keys: testticket.Keys(), Certificate: certificates.service("agent-runtime-gateway")}
	for name, test := range map[string]struct {
		change func(*Config)
		ok     bool
	}{
		"the token":       {func(*Config) {}, true},
		"neither":         {func(c *Config) { c.Certificate = nil }, false},
		"a short token":   {func(c *Config) { c.ServiceToken = "short" }, false},
		"not of an admin": {func(c *Config) { c.AdminToken = secretOf("admin") }, false},
		"not of devices":  {func(c *Config) { c.ReceiptToken, c.HostURL = secretOf("receipt"), "http://127.0.0.1:1" }, false},
	} {
		cfg := base
		test.change(&cfg)
		s, err := New(cfg)
		if (err == nil) != test.ok {
			t.Errorf("%s: %v", name, err)
		}
		if err == nil {
			// The port for tokens has none of it, even for an empty one.
			w := httptest.NewRecorder()
			r := httptest.NewRequest(http.MethodGet, "/internal/v1/route", nil)
			r.Header.Set("Authorization", "Bearer ")
			if s.ServeHTTP(w, r); w.Code != 404 {
				t.Errorf("the route has status %d without a token", w.Code)
			}
			_ = s.Close()
		}
	}
}

// What a worker sends by certificate counts for a gateway that leaves.
func TestDrainWaitsForAPublisherWithACertificate(t *testing.T) {
	certificates := certified{t, mtlstest.NewCA(t)}
	cfg := Config{Keys: testticket.Keys(), Certificate: certificates.service("agent-runtime-gateway")}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	base := mtlstest.Serve(t, cfg.Certificate.Listener, s.Internal())
	shown := certificates.service("agent-runtime").Transport()
	p, err := Open(t.Context(), base, "", "", shown, Init{OperationID: "op1", UserID: "owner", StreamID: "s1", Epoch: 1, TopicID: "topic"})
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	if n := s.gate.publishers.Load(); n != 1 {
		t.Errorf("%d publishers", n)
	}
	if _, err := (devicegateway.Client{BaseURL: base, Transport: shown}).Lookup(t.Context(), devicegateway.Target{UserID: "u", DeviceID: "d"}); err == nil || !strings.Contains(err.Error(), "404") {
		t.Errorf("a gateway without devices: %v", err)
	}
}

// Tokens may have what separates the callers in the settings of other services.
func TestATokenIsTakenAsItIs(t *testing.T) {
	odd := func(name string) string { return name + ",a b=ü," + secretOf(name) }
	service, receipts := odd("service"), odd("receipt")
	cfg := kinds(t)["serves devices"]
	cfg.Keys, cfg.ServiceToken, cfg.ReceiptToken = testticket.Keys(), service, receipts
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	server := httptest.NewServer(s)
	defer server.Close()
	for token, want := range map[string]int{service: 200, receipts: 403, "": 401, "other": 401} {
		if got := ask(t, http.DefaultClient, server.URL, "GET "+routePath, http.Header{"Authorization": {"Bearer " + token}}); got != want {
			t.Errorf("%.8s: %d, not %d", token, got, want)
		}
	}
}
