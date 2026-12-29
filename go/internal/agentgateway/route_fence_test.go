package agentgateway

import (
	"crypto/rand"
	"net/http"
	"testing"

	"github.com/lobehub/lobehub/go/internal/devicegateway"
	"github.com/lobehub/lobehub/go/internal/testutil/testredis"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

func TestRouteAdmissionFencesOldRoles(t *testing.T) {
	key := func() string { return rand.Text() + rand.Text() }
	cfg := Config{AgentRouteVersion: 9, DeviceRouteVersion: 4, Keys: testticket.Keys(), ServiceToken: key(), HostURL: "http://127.0.0.1:1", ReceiptToken: key(), CheckpointRedisURL: testredis.URL(t), DeploymentID: rand.Text()}
	s := replica(t, cfg)
	r := s.routeDescriptor()
	if r.AgentAuthority != "go" || r.DeviceAuthority != "go" || r.AgentRouteVersion != 9 || r.DeviceRouteVersion != 4 {
		t.Fatal(r)
	}
	init := s.init
	init.AgentAuthority = "edge"
	init.RouteVersion = 9
	if p, err := Open(t.Context(), s.url, cfg.ServiceToken, "", nil, init); err == nil {
		_ = p.Close()
		t.Fatal("reused a different authority at the same revision")
	}
	init.AgentAuthority = "go"
	init.RouteVersion = 8
	if p, err := Open(t.Context(), s.url, cfg.ServiceToken, "", nil, init); err == nil {
		_ = p.Close()
		t.Fatal("stale route")
	}
	init.RouteVersion = 9
	p := s.publisher(t, init)
	client := devicegateway.Client{BaseURL: s.url, ServiceToken: cfg.ServiceToken}
	target := devicegateway.Target{UserID: "owner", DeviceID: "laptop"}
	info, err := client.Lookup(t.Context(), target)
	if err != nil || info.Online || info.Target != target || info.Authority != "go" || info.RouteVersion != 4 {
		t.Fatal(info, err)
	}
	_ = p.Close()
	if err := s.Drain(t.Context()); err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequestWithContext(t.Context(), "GET", s.url+"/internal/v1/route", nil)
	req.Header.Set("Authorization", "Bearer "+cfg.ServiceToken)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 503 {
		t.Fatal("draining gateway advertised itself")
	}
}
