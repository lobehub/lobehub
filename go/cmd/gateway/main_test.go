package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/lobehub/lobehub/go/agent/device"
	"github.com/lobehub/lobehub/go/agent/testredis"
	"github.com/lobehub/lobehub/go/gateway"
	"github.com/lobehub/lobehub/go/observe"
)

func secret() string { return rand.Text() + rand.Text() }

// serve runs the command with these settings until it is ready.
func serve(t *testing.T, env map[string]string) (base string, done <-chan error, cancel context.CancelFunc) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	ln.Close()
	for _, name := range strings.Fields("GATEWAY_REQUEST_SECRET LOOP_GATEWAY_REDIS_URL LOOP_GATEWAY_PEERS LOOP_GATEWAY_INSTANCE_ID LOOP_GATEWAY_PEER_TOKEN LOOP_AGENT_BRIDGE_URL LOOP_AGENT_BRIDGE_TOKEN LOOP_AGENT_BRIDGE_VERSION LOOP_DEVICE_BRIDGE_URL LOOP_DEVICE_BRIDGE_TOKEN LOOP_DEVICE_BRIDGE_VERSION LOOP_AGENT_ROUTE_VERSION LOOP_DEVICE_ROUTE_VERSION LOOP_DEVICE_RECEIPT_TOKEN LOOP_DEVICE_GRANT_TOKEN LOOP_HOST_URL LOOP_GATEWAY_ADMIN_TOKEN LOOP_GATEWAY_ALLOWED_ORIGINS LOOP_GATEWAY_MAX_WINDOWS LOOP_GATEWAY_MAX_PUBLISHERS") {
		t.Setenv(name, "")
	}
	t.Setenv("LOOP_GATEWAY_MODE", "standalone")
	t.Setenv("LOOP_GATEWAY_ADDR", addr)
	t.Setenv(observe.Addr, "127.0.0.1:0")
	t.Setenv("LOOP_GATEWAY_SERVICE_TOKEN", secret())
	t.Setenv("LOOP_GATEWAY_JWT_SECRET", secret())
	t.Setenv("LOOP_CHECKPOINT_REDIS_URL", testredis.URL(t))
	t.Setenv("LOOP_DEPLOYMENT_ID", rand.Text())
	for name, value := range env {
		t.Setenv(name, value)
	}
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	ended := make(chan error, 1)
	go func() { ended <- run(ctx, observe.NewRegistry(observe.Info{})) }()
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
	if err := run(t.Context(), observe.NewRegistry(observe.Info{})); err == nil || !strings.Contains(err.Error(), "GATEWAY_REQUEST_SECRET") || strings.Contains(err.Error(), "edge secret") {
		t.Error(err)
	}
}

func TestDrainReleasesNativeTaskStreamBeforeHTTPShutdown(t *testing.T) {
	key := secret()
	base, done, cancel := serve(t, map[string]string{
		"LOOP_GATEWAY_JWT_SECRET": key, "LOOP_DEVICE_RECEIPT_TOKEN": secret(), "LOOP_HOST_URL": "http://127.0.0.1:1",
	})
	client := &http.Client{Timeout: 5 * time.Second}
	now := time.Now().Unix()
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{"iss": "urn:lobehub:loop", "aud": "urn:lobehub:loop:device",
		"sub": "actor", "deviceId": "test", "iat": now, "exp": now + 60}).SignedString([]byte(key))
	if err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequestWithContext(t.Context(), http.MethodPost, base+"/loop/v1/devices/test/sessions", strings.NewReader(`{"version":1}`))
	req.Header.Set("Authorization", "Bearer "+token)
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
