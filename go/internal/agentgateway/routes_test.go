package agentgateway

import (
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/internal/bridge"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

func TestInternalGatewayRoute(t *testing.T) {
	key := func() string { return rand.Text() + rand.Text() }
	link := func(role string, v uint64) *bridge.Config {
		return &bridge.Config{Role: role, Version: v, Token: key(), URL: "ws://127.0.0.1:1"}
	}
	for _, tc := range []struct {
		agent, device *bridge.Config
		want          Route
	}{
		{nil, nil, Route{"go-v1", "standalone", "go", "disabled", 1, 0}},
		{link("agent", 7), nil, Route{"go-v1", "hybrid", "edge", "go", 7, 1}},
		{nil, link("device", 19), Route{"go-v1", "hybrid", "go", "edge", 1, 19}},
		{link("agent", 2), link("device", 3), Route{"go-v1", "hybrid", "edge", "edge", 2, 3}},
	} {
		t.Run(tc.want.AgentAuthority+"-"+tc.want.DeviceAuthority, func(t *testing.T) {
			cfg := Config{ServiceToken: key(), Keys: testticket.Keys(), AdminToken: key(), AgentBridge: tc.agent, DeviceBridge: tc.device}
			if tc.want.DeviceAuthority == "go" {
				cfg.CheckpointRedisURL, cfg.DeploymentID = testredis.URL(t), rand.Text()
				cfg.ReceiptToken = key()
				cfg.HostURL = "http://127.0.0.1:1"
			}
			s, err := New(cfg)
			if err != nil {
				t.Fatal(err)
			}
			closed := false
			defer func() {
				if !closed {
					_ = s.Close()
				}
			}()
			probe := func(token, origin string, expected int) {
				t.Helper()
				req := httptest.NewRequest(http.MethodGet, "/internal/v1/route", nil)
				req.Header.Set("Authorization", "Bearer "+token)
				req.Header.Set("Origin", origin)
				w := httptest.NewRecorder()
				s.ServeHTTP(w, req)
				if w.Code != expected || w.Header().Get("Cache-Control") != "no-store" {
					t.Fatal(w.Code, w.Body)
				}
				if expected != 200 {
					return
				}
				var got Route
				if json.Unmarshal(w.Body.Bytes(), &got) != nil || got != tc.want || strings.Contains(w.Body.String(), "127.0.0.1") || strings.Contains(w.Body.String(), token) {
					t.Fatal("invalid descriptor", got)
				}
			}
			probe("", "", 401)
			probe(cfg.AdminToken, "", 401)
			probe(testticket.Browser(t, "owner"), "", 401)
			probe(cfg.ServiceToken, "https://browser.invalid", 401)
			probe(cfg.ServiceToken, "", 200)
			if s.stats()["bridges"] != 0 {
				t.Fatal("probe opened a downstream stream")
			}
			if err := s.Close(); err != nil {
				t.Fatal(err)
			}
			closed = true
			probe(cfg.ServiceToken, "", 503)
		})
	}
}
