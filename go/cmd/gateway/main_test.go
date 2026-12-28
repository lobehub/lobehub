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

	"github.com/lobehub/lobehub/go/agent/device"
	"github.com/lobehub/lobehub/go/agent/testredis"
	"github.com/lobehub/lobehub/go/agent/testticket"
	"github.com/lobehub/lobehub/go/gateway"
	oidcv1 "github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1/oidcv1connect"
)

func secret() string { return rand.Text() + rand.Text() }

func freeAddr(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	return ln.Addr().String()
}

// published is where a LobeHub Server shows the key of testticket.
func published(t *testing.T) string {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(testticket.Default.Public())
	}))
	t.Cleanup(server.Close)
	return server.URL + "/oidc/jwks"
}

// serve runs the command with these settings until it is ready.
func serve(t *testing.T, env map[string]string) (base string, done <-chan error, cancel context.CancelFunc) {
	t.Helper()
	addr := freeAddr(t)
	for _, name := range strings.Fields("GATEWAY_REQUEST_SECRET LOOP_GATEWAY_REDIS_URL LOOP_GATEWAY_PEERS LOOP_GATEWAY_INSTANCE_ID LOOP_GATEWAY_PEER_TOKEN LOOP_AGENT_BRIDGE_URL LOOP_AGENT_BRIDGE_TOKEN LOOP_AGENT_BRIDGE_VERSION LOOP_DEVICE_BRIDGE_URL LOOP_DEVICE_BRIDGE_TOKEN LOOP_DEVICE_BRIDGE_VERSION LOOP_AGENT_ROUTE_VERSION LOOP_DEVICE_ROUTE_VERSION LOOP_DEVICE_RECEIPT_TOKEN LOOP_DEVICE_GRANT_TOKEN LOOP_HOST_URL LOOP_GATEWAY_ADMIN_TOKEN LOOP_GATEWAY_ALLOWED_ORIGINS LOOP_GATEWAY_MAX_WINDOWS LOOP_GATEWAY_MAX_PUBLISHERS LOOP_GATEWAY_PUBLIC_ADDR OIDC_SERVICE_URL OIDC_SERVICE_TOKEN") {
		t.Setenv(name, "")
	}
	t.Setenv("LOOP_GATEWAY_MODE", "standalone")
	t.Setenv("LOOP_GATEWAY_ADDR", addr)
	t.Setenv("LOOP_GATEWAY_SERVICE_TOKEN", secret())
	t.Setenv("LOOP_GATEWAY_JWKS_URL", published(t))
	t.Setenv("LOOP_CHECKPOINT_REDIS_URL", testredis.URL(t))
	t.Setenv("LOOP_DEPLOYMENT_ID", rand.Text())
	for name, value := range env {
		t.Setenv(name, value)
	}
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	ended := make(chan error, 1)
	go func() { ended <- run(ctx) }()
	base = "http://" + addr
	client := &http.Client{Timeout: 5 * time.Second}
	for {
		res, err := client.Get(base + "/readyz")
		if err == nil {
			res.Body.Close()
			if res.StatusCode == 200 {
				return base, ended, cancel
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
	base, _, _ := serve(t, map[string]string{
		"LOOP_GATEWAY_MODE": "hybrid", "GATEWAY_REQUEST_SECRET": "edge-secret\n",
		"LOOP_AGENT_BRIDGE_URL": url, "LOOP_AGENT_BRIDGE_TOKEN": agent,
		"LOOP_DEVICE_BRIDGE_URL": url, "LOOP_DEVICE_BRIDGE_TOKEN": devices,
	})
	service := os.Getenv("LOOP_GATEWAY_SERVICE_TOKEN")
	if _, err := gateway.Open(t.Context(), base, service, "", gateway.Init{OperationID: "op", StreamID: "s", UserID: "u", TopicID: "t", Epoch: 1}); err == nil {
		t.Error("published without a peer")
	}
	if _, err := (device.Client{BaseURL: base, ServiceToken: service}).Lookup(t.Context(), device.Target{UserID: "u", DeviceID: "d"}); err == nil {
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
	if err := run(t.Context()); err == nil || !strings.Contains(err.Error(), "GATEWAY_REQUEST_SECRET") || strings.Contains(err.Error(), "edge secret") {
		t.Error(err)
	}
}

func TestDrainReleasesNativeTaskStreamBeforeHTTPShutdown(t *testing.T) {
	base, done, cancel := serve(t, map[string]string{
		"LOOP_DEVICE_RECEIPT_TOKEN": secret(), "LOOP_HOST_URL": "http://127.0.0.1:1",
	})
	client := &http.Client{Timeout: 5 * time.Second}
	req, _ := http.NewRequestWithContext(t.Context(), http.MethodPost, base+"/loop/v1/devices/test/sessions", strings.NewReader(`{"version":1}`))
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
	req, _ = http.NewRequestWithContext(t.Context(), http.MethodGet, base+"/loop/v1/devices/test/tasks", nil)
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
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("idle native stream blocked shutdown")
	}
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
	env := map[string]string{"LOOP_GATEWAY_JWKS_URL": "", "OIDC_SERVICE_URL": server.URL, "OIDC_SERVICE_TOKEN": service.credential}
	t.Run("answers", func(t *testing.T) {
		base, _, _ := serve(t, env)
		if code := open(base); code != -1 {
			t.Fatalf("closed with %d", code)
		}
	})
	t.Run("does not answer at the start", func(t *testing.T) {
		service.down.Store(true)
		base, done, _ := serve(t, env)
		if code := open(base); code != websocket.StatusTryAgainLater {
			t.Fatalf("closed with %d", code)
		}
		select {
		case err := <-done:
			t.Fatal("the gateway stopped", err)
		default:
		}
	})
}

func TestThePublicListener(t *testing.T) {
	public := freeAddr(t)
	base, done, cancel := serve(t, map[string]string{"LOOP_GATEWAY_PUBLIC_ADDR": public, "LOOP_GATEWAY_ADMIN_TOKEN": secret()})
	status := func(base, path string) int {
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, base+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+os.Getenv("LOOP_GATEWAY_ADMIN_TOKEN"))
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode
	}
	const metrics = "/internal/v1/admin/metrics"
	if inside, outside := status(base, metrics), status("http://"+public, metrics); inside != 200 || outside != 404 {
		t.Errorf("the metrics have status %d inside, %d outside", inside, outside)
	}
	ws, _, err := websocket.Dial(t.Context(), "ws://"+public+"/v2/ws?token="+testticket.Browser(t, "owner"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	if _, ready, err := ws.Read(t.Context()); err != nil || !strings.Contains(string(ready), `"ready"`) {
		t.Fatalf("got %s, %v", ready, err)
	}
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the public listener blocked the shutdown")
	}
	if conn, err := net.Dial("tcp", public); err == nil {
		conn.Close()
		t.Error("the public listener is still open")
	}
}

func TestTheKeysHaveOneSource(t *testing.T) {
	for name, env := range map[string]map[string]string{
		"none":          {},
		"both":          {"OIDC_SERVICE_URL": "http://127.0.0.1:1", "OIDC_SERVICE_TOKEN": secret(), "LOOP_GATEWAY_JWKS_URL": "http://127.0.0.1:1/oidc/jwks"},
		"no credential": {"OIDC_SERVICE_URL": "http://127.0.0.1:1"},
		"not a URL":     {"LOOP_GATEWAY_JWKS_URL": "lobehub.test/oidc/jwks"},
	} {
		for _, variable := range []string{"OIDC_SERVICE_URL", "OIDC_SERVICE_TOKEN", "LOOP_GATEWAY_JWKS_URL"} {
			t.Setenv(variable, env[variable])
		}
		if _, err := ticketKeys(); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
