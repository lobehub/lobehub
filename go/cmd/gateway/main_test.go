package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/lobehub/lobehub/go/agent/testredis"
)

func TestDrainReleasesNativeTaskStreamBeforeHTTPShutdown(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	ln.Close()
	secret := func() string { return rand.Text() + rand.Text() }
	key := secret()
	for _, name := range strings.Fields("LOOP_GATEWAY_REDIS_URL LOOP_GATEWAY_PEERS LOOP_GATEWAY_INSTANCE_ID LOOP_GATEWAY_PEER_TOKEN LOOP_AGENT_BRIDGE_URL LOOP_AGENT_BRIDGE_TOKEN LOOP_AGENT_BRIDGE_VERSION LOOP_DEVICE_BRIDGE_URL LOOP_DEVICE_BRIDGE_TOKEN LOOP_DEVICE_BRIDGE_VERSION LOOP_AGENT_ROUTE_VERSION LOOP_DEVICE_ROUTE_VERSION LOOP_GATEWAY_ADMIN_TOKEN LOOP_GATEWAY_ALLOWED_ORIGINS LOOP_GATEWAY_MAX_WINDOWS LOOP_GATEWAY_MAX_PUBLISHERS") {
		t.Setenv(name, "")
	}
	t.Setenv("LOOP_GATEWAY_MODE", "standalone")
	t.Setenv("LOOP_GATEWAY_ADDR", addr)
	t.Setenv("LOOP_GATEWAY_SERVICE_TOKEN", secret())
	t.Setenv("LOOP_GATEWAY_JWT_SECRET", key)
	t.Setenv("LOOP_CHECKPOINT_REDIS_URL", testredis.URL(t))
	t.Setenv("LOOP_DEPLOYMENT_ID", rand.Text())
	t.Setenv("LOOP_DEVICE_RECEIPT_TOKEN", secret())
	t.Setenv("LOOP_HOST_URL", "http://127.0.0.1:1")
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- run(ctx) }()
	base := "http://" + addr
	client := &http.Client{Timeout: 5 * time.Second}
	for {
		res, err := client.Get(base + "/readyz")
		if err == nil {
			res.Body.Close()
			if res.StatusCode == 200 {
				break
			}
		}
		select {
		case err := <-done:
			t.Fatal(err)
		case <-time.After(10 * time.Millisecond):
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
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
