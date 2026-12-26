package device

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestPublicCapabilitiesRequireExactFlags(t *testing.T) {
	for _, tc := range []struct{ raw, channel, expected string }{
		{`{"LOOPMCPV1":true,"LOOPDIRECTORYV1":true,"loopPtyV1":"cli"}`, "", `{}`},
		{`{"loopMcpV1":"true","loopDirectoryV1":true,"private":"hidden"}`, "invalid", `{"loopDirectoryV1":true}`},
		{`{"loopMcpV1":true,"loopDirectoryV1":"true","loopPtyV1":"desktop","streaming":"bad"}`, "cli", `{"loopMcpV1":true,"loopPtyV1":"cli"}`},
	} {
		if got := string(PublicCapabilities(json.RawMessage(tc.raw), tc.channel)); got != tc.expected {
			t.Fatalf("unexpected public flags %q", got)
		}
	}
}

func TestLookupManyOnDemand(t *testing.T) {
	const token = "synthetic-test-device-gateway-token"
	var opens, checks atomic.Int64
	test := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		opens.Add(1)
		workerRPC(t.Context(), w, r, token, func(ctx context.Context, p packet) response {
			checks.Add(1)
			target := p.Request.Target
			if p.Type != "lookup" || target.UserID != "user" || target.WorkspaceID != "workspace" || len(p.Request.Arguments) > 0 || len(p.Request.CandidateIDs) != 0 {
				return response{Error: "scope"}
			}
			if target.DeviceID == "wrong" {
				target.UserID = "foreign"
			}
			return response{Info: Info{Target: target, Online: true, Authority: "go", RouteVersion: 1, SessionEpoch: 42, Platform: "private-hostname", Capabilities: json.RawMessage(`{"loopMcpV1":true,"token":"private"}`)}}
		})
	}))
	defer test.Close()
	c := Client{BaseURL: test.URL, ServiceToken: token}
	ids := []string{"first", "second", "third"}
	rs, err := c.LookupMany(t.Context(), "user", "workspace", ids)
	if err != nil || len(rs) != 3 || opens.Load() != 1 || checks.Load() != 3 {
		t.Fatal(err, rs, opens.Load(), checks.Load())
	}
	for i, info := range rs {
		if info.DeviceID != ids[i] || info.Platform != "" || strings.Contains(string(info.Capabilities), "private") || !strings.Contains(string(info.Capabilities), "loopMcpV1") {
			t.Fatal("bad projection")
		}
	}
	if _, err = c.LookupMany(t.Context(), "user", "workspace", []string{"first", "first"}); err == nil || checks.Load() != 3 {
		t.Fatal("duplicate device queried")
	}
	if _, err = c.LookupMany(t.Context(), "user", "workspace", []string{"first", "wrong"}); err == nil {
		t.Fatal("partial or mismatched reply")
	}
}
