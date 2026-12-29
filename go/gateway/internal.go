package gateway

import (
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/lobehub/lobehub/go/access"
	"github.com/lobehub/lobehub/go/agent/device"
	"github.com/lobehub/lobehub/go/caller"
)

const (
	routePath  = "/internal/v1/route"
	revokePath = "/internal/v1/revoke"

	worker = "agent-runtime"
)

// callers are the services that may use what is not for clients and devices. A
// gateway has only the lines of what it serves: without devices it has none for
// them. /internal/v1/admin and the replicas of a gateway are not in it. Each has
// a credential of its own, on the port for tokens.
var callers = access.Table{
	access.GetAccessTable:       {access.AnyService},
	"GET " + routePath:          {worker},
	"GET " + publishPath:        {worker},
	"GET " + device.WorkerPath:  {worker},
	"POST " + device.OnlinePath: {caller.MainService},
	"POST " + revokePath:        {},
}

// services has the handlers for LobeHub's other services, and the lines of the
// table for them.
type services struct {
	mux   *http.ServeMux
	table access.Table
}

func newServices() *services {
	return &services{http.NewServeMux(), access.Table{}}
}

// HandleFunc panics for a route that nobody has decided on.
func (s *services) HandleFunc(route string, handler func(http.ResponseWriter, *http.Request)) {
	allowed, listed := callers[route]
	if !listed {
		panic("the access table has no line for " + route)
	}
	s.table[route] = allowed
	s.mux.HandleFunc(route, handler)
}

// describe comes last: it tells what was added before.
func (s *services) describe(about access.Service) {
	s.table[access.GetAccessTable] = callers[access.GetAccessTable]
	s.mux.Handle(s.table.Handler(about))
}

// behind lets those in that the table allows. A web page is none of them,
// whatever it knows.
func (s *Server) behind(transport string, caller func(*http.Request) string) http.Handler {
	guarded := s.internal.table.Guard(access.Door{Transport: transport, Caller: func(r *http.Request) string {
		if r.Header.Get("Origin") != "" {
			return ""
		}
		return caller(r)
	}}, s.requests, s.internal.mux)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		guarded.ServeHTTP(w, r)
	})
}

func (cfg *Config) secrets() []string {
	return []string{cfg.ServiceToken, cfg.AdminToken, cfg.ReceiptToken, cfg.GrantToken}
}

// checkSecrets wants a way for the worker to come in, and no secret twice.
func (cfg *Config) checkSecrets() error {
	service, devices := cfg.ServiceToken, cfg.ReceiptToken != "" || cfg.GrantToken != ""
	switch {
	case service == "" && cfg.Certificate == nil:
		return errors.New("configure a certificate, or a gateway service token of at least 32 bytes")
	case service != "" && (len(service) < 32 || strings.TrimSpace(service) != service):
		return errors.New("configure a gateway service token of at least 32 bytes")
	case service == "" && (cfg.AdminToken != "" || devices):
		// What they are for is on the port for tokens. Without a service token
		// that port is open to the public.
		return errors.New("the admin token and the tokens for devices need a gateway service token as well")
	case service != "" && (service == cfg.ReceiptToken || service == cfg.GrantToken):
		return errors.New("configure distinct gateway, device receipt and grant secrets")
	case cfg.AdminToken != "" && (len(cfg.AdminToken) < 32 || cfg.AdminToken == service || cfg.AdminToken == cfg.ReceiptToken || cfg.AdminToken == cfg.GrantToken):
		return errors.New("configure a separate admin token of at least 32 bytes")
	case cfg.Cluster != nil && devices && (slices.Contains(cfg.secrets(), cfg.Cluster.PeerToken) || cfg.AgentBridge != nil && cfg.Cluster.PeerToken == cfg.AgentBridge.Token):
		return errors.New("dedicated peer identity required")
	}
	return nil
}

// credentials name the services by the tokens that they have here.
func (cfg *Config) credentials() (caller.Credentials, error) {
	pairs := worker + "=" + cfg.ServiceToken
	if cfg.ReceiptToken != "" {
		pairs += "," + caller.MainService + "=" + cfg.ReceiptToken
	}
	return caller.ParseCredentials(pairs)
}

// Internal serves what is for LobeHub's other services, to callers that show a
// certificate. It is for a listener of that certificate.
func (s *Server) Internal() http.Handler {
	return s.admitted(s.behind("mtls", s.cfg.Certificate.Caller))
}
