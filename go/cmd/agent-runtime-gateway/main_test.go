package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/coder/websocket"

	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1/oidcv1connect"
	"github.com/lobehub/lobehub/go/internal/agentgateway"
	"github.com/lobehub/lobehub/go/internal/devicegateway"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
	"github.com/lobehub/lobehub/go/pkg/access"
	"github.com/lobehub/lobehub/go/pkg/mtls"
	"github.com/lobehub/lobehub/go/pkg/mtls/mtlstest"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
)

func secret() string { return rand.Text() + rand.Text() }

// published is where a LobeHub Server shows the key of testticket.
func published(t *testing.T) string {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(testticket.Default.Public())
	}))
	t.Cleanup(server.Close)
	return server.URL + "/oidc/jwks"
}

// running is the command while it serves. probes is the base of the port for
// metrics and probes.
type running struct {
	ports
	base, probes string
	ended        <-chan error
	stop         context.CancelFunc
}

func unheard(ports) {}

// freeAddress is one that nothing listens on now.
func freeAddress(t *testing.T) string {
	t.Helper()
	free, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer free.Close()
	return free.Addr().String()
}

// client opens a connection for each request. One that keeps them can open a
// connection it then does not need, and the gateway waits five seconds for the
// first request on it before it stops.
var client = &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}

// serve runs the command with these settings until it is ready.
func serve(t *testing.T, env map[string]string) running {
	t.Helper()
	for _, name := range strings.Fields("GATEWAY_REQUEST_SECRET AGENT_RUNTIME_GATEWAY_REDIS_URL AGENT_RUNTIME_GATEWAY_PEERS AGENT_RUNTIME_GATEWAY_INSTANCE_ID AGENT_RUNTIME_GATEWAY_PEER_TOKEN AGENT_RUNTIME_AGENT_BRIDGE_URL AGENT_RUNTIME_AGENT_BRIDGE_TOKEN AGENT_RUNTIME_DEVICE_BRIDGE_URL AGENT_RUNTIME_DEVICE_BRIDGE_TOKEN AGENT_RUNTIME_AGENT_ROUTE_VERSION AGENT_RUNTIME_DEVICE_ROUTE_VERSION AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN AGENT_RUNTIME_DEVICE_GRANT_TOKEN AGENT_RUNTIME_HOST_URL AGENT_RUNTIME_GATEWAY_ADMIN_TOKEN AGENT_RUNTIME_GATEWAY_ALLOWED_ORIGINS AGENT_RUNTIME_GATEWAY_MAX_WINDOWS AGENT_RUNTIME_GATEWAY_MAX_PUBLISHERS AGENT_RUNTIME_GATEWAY_PUBLIC_ADDR OIDC_SERVICE_URL OIDC_SERVICE_TOKEN INTERNAL_TLS_DIR INTERNAL_TLS_PORT") {
		t.Setenv(name, "")
	}
	t.Setenv("AGENT_RUNTIME_GATEWAY_ADDR", "127.0.0.1:0")
	probes := freeAddress(t)
	t.Setenv(observe.Addr, probes)
	t.Setenv("AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN", secret())
	t.Setenv("AGENT_RUNTIME_GATEWAY_JWKS_URL", published(t))
	t.Setenv("AGENT_RUNTIME_REDIS_URL", testredis.URL(t))
	t.Setenv("AGENT_RUNTIME_DEPLOYMENT_ID", rand.Text())
	for name, value := range env {
		t.Setenv(name, value)
	}
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	ended := make(chan error, 1)
	open := make(chan running, 1)
	go func() {
		ended <- run(shutdown.New(ctx, shutdown.Plan{}), observe.NewRegistry(observe.Info{}), func(at ports) {
			open <- running{at, "http://" + at.main.Addr().String(), "http://" + probes, ended, cancel}
		})
	}()
	var it running
	select {
	case it = <-open:
	case err := <-ended:
		t.Fatal(err)
	}
	for {
		res, err := client.Get(it.probes + "/readyz")
		if err == nil {
			res.Body.Close()
			if res.StatusCode == 200 {
				return it
			}
		}
		select {
		case err := <-ended:
			t.Fatal(err)
		case <-time.After(10 * time.Millisecond):
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
}

// A WAF guards the previous gateways, which the bridges call.
func TestBridgesCarryTheRequestSecret(t *testing.T) {
	agent, devices := secret(), secret()
	seen := make(chan [2]string, 16)
	peer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen <- [2]string{r.Header.Get("Authorization"), r.Header.Get("X-Lobe-Gateway-Secret")}
		w.WriteHeader(http.StatusForbidden)
	}))
	defer peer.Close()
	url := strings.Replace(peer.URL, "http", "ws", 1)
	base := serve(t, map[string]string{
		"GATEWAY_REQUEST_SECRET":         "edge-secret\n",
		"AGENT_RUNTIME_AGENT_BRIDGE_URL": url, "AGENT_RUNTIME_AGENT_BRIDGE_TOKEN": agent,
		"AGENT_RUNTIME_DEVICE_BRIDGE_URL": url, "AGENT_RUNTIME_DEVICE_BRIDGE_TOKEN": devices,
	}).base
	service := os.Getenv("AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN")
	if _, err := agentgateway.Open(t.Context(), base, service, "", nil, agentgateway.Init{OperationID: "op", StreamID: "s", UserID: "u", TopicID: "t", Epoch: 1}); err == nil {
		t.Error("published without a peer")
	}
	if _, err := (devicegateway.Client{BaseURL: base, ServiceToken: service}).Lookup(t.Context(), devicegateway.Target{UserID: "u", DeviceID: "d"}); err == nil {
		t.Error("found a device without a peer")
	}
	for _, token := range []string{agent, devices} {
		select {
		case got := <-seen:
			if got != [2]string{"Bearer " + token, "edge-secret"} {
				t.Errorf("the peer got %q", got)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("the peer was not called")
		}
	}

	t.Setenv("GATEWAY_REQUEST_SECRET", "edge secret")
	if err := run(shutdown.New(t.Context(), shutdown.Plan{}), observe.NewRegistry(observe.Info{}), unheard); err == nil || !strings.Contains(err.Error(), "GATEWAY_REQUEST_SECRET") || strings.Contains(err.Error(), "edge secret") {
		t.Error(err)
	}
}

func TestDrainReleasesNativeTaskStreamBeforeHTTPShutdown(t *testing.T) {
	it := serve(t, map[string]string{
		"AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN": secret(), "AGENT_RUNTIME_HOST_URL": "http://127.0.0.1:1",
	})
	client := &http.Client{Timeout: 5 * time.Second}
	req, _ := http.NewRequestWithContext(t.Context(), http.MethodPost, it.base+"/agent-runtime/v1/devices/test/sessions", strings.NewReader(`{"version":1}`))
	req.Header.Set("Authorization", "Bearer "+testticket.Device(t, "actor", "test"))
	res, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var session struct {
		SessionID    string
		SessionEpoch uint64
	}
	if res.StatusCode != 201 || json.NewDecoder(res.Body).Decode(&session) != nil {
		res.Body.Close()
		t.Fatalf("session %d", res.StatusCode)
	}
	res.Body.Close()
	req, _ = http.NewRequestWithContext(t.Context(), http.MethodGet, it.base+"/agent-runtime/v1/devices/test/tasks", nil)
	req.Header.Set("Authorization", "Bearer "+session.SessionID)
	req.Header.Set("X-Session-Epoch", fmt.Sprint(session.SessionEpoch))
	stream, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Body.Close()
	if stream.StatusCode != 200 {
		t.Fatalf("tasks %d", stream.StatusCode)
	}
	it.stop()
	select {
	case err := <-it.ended:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("idle native stream blocked shutdown")
	}
}

// The bridges that are set decide whether the gateway is on its own.
func TestTheBridgesDecideTheMode(t *testing.T) {
	bridged := func(role string) map[string]string {
		return map[string]string{"AGENT_RUNTIME_" + role + "_BRIDGE_URL": "ws://127.0.0.1:1", "AGENT_RUNTIME_" + role + "_BRIDGE_TOKEN": secret()}
	}
	for name, test := range map[string]struct {
		env  map[string]string
		want agentgateway.Route
	}{
		"no bridge": {nil, agentgateway.Route{Engine: "go-v1", Mode: "standalone", AgentAuthority: "go", AgentRouteVersion: 1, DeviceAuthority: "disabled"}},
		"clients":   {bridged("AGENT"), agentgateway.Route{Engine: "go-v1", Mode: "hybrid", AgentAuthority: "edge", AgentRouteVersion: 1, DeviceAuthority: "disabled"}},
		"devices":   {bridged("DEVICE"), agentgateway.Route{Engine: "go-v1", Mode: "hybrid", AgentAuthority: "go", AgentRouteVersion: 1, DeviceAuthority: "edge", DeviceRouteVersion: 1}},
	} {
		t.Run(name, func(t *testing.T) {
			base := serve(t, test.env).base
			req, _ := http.NewRequestWithContext(t.Context(), http.MethodGet, base+"/internal/v1/route", nil)
			req.Header.Set("Authorization", "Bearer "+os.Getenv("AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN"))
			res, err := client.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			var got agentgateway.Route
			if err := json.NewDecoder(res.Body).Decode(&got); err != nil || got != test.want {
				t.Errorf("got %+v, %v", got, err)
			}
		})
	}
	t.Run("half a bridge", func(t *testing.T) {
		serve(t, nil)
		t.Setenv("AGENT_RUNTIME_DEVICE_BRIDGE_URL", "ws://127.0.0.1:1")
		if err := run(shutdown.New(t.Context(), shutdown.Plan{}), observe.NewRegistry(observe.Info{}), unheard); err == nil || !strings.Contains(err.Error(), "bridge") {
			t.Error(err)
		}
	})
}

// oidcService answers with the key of testticket, as the OIDC service does.
type oidcService struct {
	oidcv1connect.UnimplementedTokenServiceHandler
	credential string
	down       atomic.Bool
}

func (s *oidcService) GetInternalKeys(ctx context.Context, _ *oidcv1.GetInternalKeysRequest) (*oidcv1.GetInternalKeysResponse, error) {
	if s.down.Load() {
		return nil, connect.NewError(connect.CodeUnavailable, errors.New("down"))
	}
	if call, ok := connect.CallInfoForHandlerContext(ctx); !ok || call.RequestHeader().Get("Authorization") != "Bearer "+s.credential {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("another caller"))
	}
	set, err := json.Marshal(testticket.Default.Public())
	return &oidcv1.GetInternalKeysResponse{Jwks: string(set)}, err
}

func TestTheKeysOfTheTicketsComeFromTheOIDCService(t *testing.T) {
	service := &oidcService{credential: secret()}
	mux := http.NewServeMux()
	mux.Handle(oidcv1connect.NewTokenServiceHandler(service))
	server := httptest.NewServer(mux)
	defer server.Close()
	open := func(base string) websocket.StatusCode {
		ws, _, err := websocket.Dial(t.Context(), strings.Replace(base, "http", "ws", 1)+"/v2/ws?token="+testticket.Browser(t, "owner"), nil)
		if err != nil {
			t.Fatal(err)
		}
		defer ws.CloseNow()
		_, _, err = ws.Read(t.Context())
		return websocket.CloseStatus(err)
	}
	env := map[string]string{"AGENT_RUNTIME_GATEWAY_JWKS_URL": "", "OIDC_SERVICE_URL": server.URL, "OIDC_SERVICE_TOKEN": service.credential}
	t.Run("answers", func(t *testing.T) {
		base := serve(t, env).base
		if code := open(base); code != -1 {
			t.Fatalf("closed with %d", code)
		}
	})
	t.Run("does not answer at the start", func(t *testing.T) {
		service.down.Store(true)
		it := serve(t, env)
		if code := open(it.base); code != websocket.StatusTryAgainLater {
			t.Fatalf("closed with %d", code)
		}
		select {
		case err := <-it.ended:
			t.Fatal("the gateway stopped", err)
		default:
		}
	})
}

func TestThePublicListener(t *testing.T) {
	it := serve(t, map[string]string{"AGENT_RUNTIME_GATEWAY_PUBLIC_ADDR": "127.0.0.1:0", "AGENT_RUNTIME_GATEWAY_ADMIN_TOKEN": secret()})
	public := it.public.Addr().String()
	status := func(base, path string) int {
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, base+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+os.Getenv("AGENT_RUNTIME_GATEWAY_ADMIN_TOKEN"))
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	const stats = "/internal/v1/admin/stats"
	if inside, outside := status(it.base, stats), status("http://"+public, stats); inside != 200 || outside != 404 {
		t.Errorf("the numbers of the gateway have status %d inside, %d outside", inside, outside)
	}
	if inside, outside := status(it.base, "/metrics"), status("http://"+public, "/metrics"); inside != 404 || outside != 404 {
		t.Errorf("metrics have a port of their own, not status %d inside and %d outside", inside, outside)
	}
	ws, _, err := websocket.Dial(t.Context(), "ws://"+public+"/v2/ws?token="+testticket.Browser(t, "owner"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	if _, ready, err := ws.Read(t.Context()); err != nil || !strings.Contains(string(ready), `"ready"`) {
		t.Fatalf("got %s, %v", ready, err)
	}
	it.stop()
	select {
	case err := <-it.ended:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the public listener blocked the shutdown")
	}
	if err := it.public.(*net.TCPListener).SetDeadline(time.Now()); !errors.Is(err, net.ErrClosed) {
		t.Error("the public listener is still open", err)
	}
}

func TestTheKeysHaveOneSource(t *testing.T) {
	for name, env := range map[string]map[string]string{
		"none":          {},
		"both":          {"OIDC_SERVICE_URL": "http://127.0.0.1:1", "OIDC_SERVICE_TOKEN": secret(), "AGENT_RUNTIME_GATEWAY_JWKS_URL": "http://127.0.0.1:1/oidc/jwks"},
		"no credential": {"OIDC_SERVICE_URL": "http://127.0.0.1:1"},
		"not a URL":     {"AGENT_RUNTIME_GATEWAY_JWKS_URL": "lobehub.test/oidc/jwks"},
	} {
		for _, variable := range []string{"OIDC_SERVICE_URL", "OIDC_SERVICE_TOKEN", "AGENT_RUNTIME_GATEWAY_JWKS_URL"} {
			t.Setenv(variable, env[variable])
		}
		if _, err := ticketKeys(); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

// The settings of production: a certificate, the two bridges, no token.
func TestAGatewayWithACertificateOnly(t *testing.T) {
	t.Run("with the bridges", func(t *testing.T) { certificateOnly(t, true) })
	t.Run("on its own", func(t *testing.T) { certificateOnly(t, false) })
}

func certificateOnly(t *testing.T, bridges bool) {
	every := mtls.CheckEvery
	mtls.CheckEvery = 20 * time.Millisecond
	t.Cleanup(func() { mtls.CheckEvery = every })
	ca := mtlstest.NewCA(t)
	open := func(name string) (string, *mtls.Certificate) {
		dir := t.TempDir()
		mtlstest.Write(t, dir, ca.Production(t, name), ca)
		it, err := mtls.Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		return dir, it
	}
	dir, _ := open("agent-runtime-gateway")
	_, worker := open("agent-runtime")
	_, port, _ := net.SplitHostPort(freeAddress(t))
	env := map[string]string{
		"AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN": "", mtls.DirVariable: dir, mtls.PortVariable: port,
		"AGENT_RUNTIME_GATEWAY_ALLOWED_ORIGINS": "https://app.lobehub.test",
	}
	// With the bridges, clients connect to the gateways behind them.
	views, devices := 426, 404
	if bridges {
		views, devices = 404, 426
		for _, role := range []string{"AGENT", "DEVICE"} {
			env["AGENT_RUNTIME_"+role+"_BRIDGE_URL"], env["AGENT_RUNTIME_"+role+"_BRIDGE_TOKEN"] = "ws://127.0.0.1:1", secret()
		}
	}
	it := serve(t, env)
	status := func(client *http.Client, address string) int {
		t.Helper()
		res, err := client.Get(address)
		if err != nil {
			return 0
		}
		res.Body.Close()
		return res.StatusCode
	}
	shown := &http.Client{Timeout: 5 * time.Second, Transport: worker.Transport()}
	inside := "https://localhost:" + port
	for path, want := range map[string]struct{ public, internal, probes int }{
		"/healthz":              {200, 404, 200},
		"/readyz":               {404, 404, 200},
		"/metrics":              {404, 404, 200},
		"/internal/v1/route":    {404, 200, 404},
		"/internal/v1/publish":  {404, 426, 404},
		"/internal/v1/device":   {404, devices, 404},
		"/internal/v1/admin/":   {404, 404, 404},
		"/v2/ws":                {views, 404, 404},
		"/ws":                   {404, 404, 404},
		"/internal/v1/nothing!": {404, 404, 404},
	} {
		if got := status(client, it.base+path); got != want.public {
			t.Errorf("%s is %d where clients connect, not %d", path, got, want.public)
		}
		if got := status(shown, inside+path); got != want.internal {
			t.Errorf("%s is %d where services connect, not %d", path, got, want.internal)
		}
		if got := status(client, it.probes+path); got != want.probes {
			t.Errorf("%s is %d where the platform connects, not %d", path, got, want.probes)
		}
	}
	before := mtlstest.Shown(t, "localhost:"+port)
	mtlstest.Write(t, dir, ca.Production(t, "agent-runtime-gateway"), ca)
	mtlstest.Renewed(t, "localhost:"+port, before)

	// The probes answer until the last caller is done.
	finish := mtlstest.Hold(t, shown, inside+"/"+access.GetAccessTable)
	it.stop()
	for end := time.Now().Add(5 * time.Second); status(client, it.probes+"/readyz") != 503; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("still ready")
		}
	}
	if got := status(client, it.probes+"/healthz"); got != 200 {
		t.Error("while the gateway leaves its health is", got)
	}
	if got := finish(); got != 200 {
		t.Error("the last caller got", got)
	}
	select {
	case err := <-it.ended:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the gateway does not leave")
	}
	if got := status(client, it.probes+"/healthz"); got != 0 {
		t.Error("the probes are still there:", got)
	}
}
