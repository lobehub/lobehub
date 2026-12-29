package worker

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"connectrpc.com/connect"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentgateway"
	"github.com/lobehub/lobehub/go/internal/bridge"
)

var (
	errAway  = connect.NewError(connect.CodeUnavailable, errors.New("the Go gateway does not answer"))
	errWrong = connect.NewError(connect.CodeFailedPrecondition, errors.New("the gateway does not fit this engine"))
)

// gate asks the gateway who serves the browsers and the devices.
type gate struct {
	url, token, secret string
	client             *http.Client
}

// newGate takes the token or the transport that shows a certificate.
func newGate(url, token, secret string, transport http.RoundTripper) *gate {
	return &gate{strings.TrimRight(url, "/") + "/internal/v1/route", token, secret, &http.Client{
		Transport:     transport,
		Timeout:       1500 * time.Millisecond,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

func (g *gate) route(ctx context.Context) (*agentruntimev1.GatewayRoute, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, g.url, nil)
	if err != nil {
		return nil, errWrong
	}
	request.Header = bridge.Headers(g.token, g.secret)
	reply, err := g.client.Do(request)
	if err != nil {
		return nil, errAway
	}
	defer reply.Body.Close()
	body, err := io.ReadAll(io.LimitReader(reply.Body, 4097))
	switch {
	case err != nil, reply.StatusCode >= 500, reply.StatusCode == http.StatusTooManyRequests:
		return nil, errAway
	case reply.StatusCode != http.StatusOK:
		return nil, errWrong
	}
	// Devices that are switched off have the version zero. A description
	// without a version is incomplete.
	var r struct {
		agentgateway.Route
		Version *uint64 `json:"deviceRouteVersion"`
	}
	if len(body) > 4096 || json.Unmarshal(body, &r) != nil || r.Version == nil {
		return nil, errWrong
	}
	route := &agentruntimev1.GatewayRoute{
		Engine: r.Engine, Mode: r.Mode, AgentAuthority: r.AgentAuthority, AgentRouteVersion: r.AgentRouteVersion,
		DeviceAuthority: r.DeviceAuthority, DeviceRouteVersion: *r.Version,
	}
	if !valid(route) {
		return nil, errWrong
	}
	return route, nil
}

// noDevices reports that the gateway serves no devices. One that does not
// answer may.
func (g *gate) noDevices(ctx context.Context) bool {
	route, err := g.route(ctx)
	return err == nil && route.GetDeviceAuthority() == "disabled"
}

func valid(r *agentruntimev1.GatewayRoute) bool {
	const most = 1<<53 - 1
	agent, device := r.GetAgentAuthority(), r.GetDeviceAuthority()
	switch {
	case r.GetEngine() != "go-v1", r.GetAgentRouteVersion() == 0, r.GetAgentRouteVersion() > most, r.GetDeviceRouteVersion() > most:
		return false
	case agent != "go" && agent != "edge", device != "go" && device != "edge" && device != "disabled":
		return false
	case (device == "disabled") != (r.GetDeviceRouteVersion() == 0):
		return false
	}
	if agent == "edge" || device == "edge" {
		return r.GetMode() == "hybrid"
	}
	return r.GetMode() == "standalone"
}
