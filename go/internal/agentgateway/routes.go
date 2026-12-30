package agentgateway

import (
	"encoding/json"
	"net/http"
)

// Route is a deployment descriptor. It grants no permission to bypass the
// Go service, send a tool or connect directly to a downstream endpoint.
type Route struct {
	Engine             string `json:"engine"`
	Mode               string `json:"mode"`
	AgentAuthority     string `json:"agentAuthority"`
	DeviceAuthority    string `json:"deviceAuthority"`
	AgentRouteVersion  uint64 `json:"agentRouteVersion"`
	DeviceRouteVersion uint64 `json:"deviceRouteVersion"`
}

func (s *Server) routeDescriptor() Route {
	r := Route{Engine: "go-v1", Mode: "standalone", AgentAuthority: "go", AgentRouteVersion: s.cfg.AgentRouteVersion, DeviceAuthority: "disabled"}
	if s.agentPeer != nil {
		r.AgentAuthority, r.AgentRouteVersion = "edge", s.agentPeer.Version()
	}
	switch {
	case s.devicePeer != nil:
		r.DeviceAuthority, r.DeviceRouteVersion = "edge", s.devicePeer.Version()
	case s.devices != nil:
		r.DeviceAuthority, r.DeviceRouteVersion = "go", s.cfg.DeviceRouteVersion
	}
	if r.AgentAuthority == "edge" || r.DeviceAuthority == "edge" {
		r.Mode = "hybrid"
	}
	return r
}

func (s *Server) describeRoute(w http.ResponseWriter, _ *http.Request) {
	if !s.ready() {
		http.Error(w, "gateway unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(s.routeDescriptor())
}
