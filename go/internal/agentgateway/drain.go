package agentgateway

import (
	"context"
	"math"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/lobehub/lobehub/go/internal/devicegateway"
)

type admission struct {
	// leaving only tells others to go elsewhere. draining refuses them.
	leaving, draining              atomic.Bool
	publishers, windows, activeRPC atomic.Int64
	overload, slowWindows          atomic.Uint64
}

// Ready reports whether new connections should come here. This gateway takes
// some even when they should not, until Drain.
func (s *Server) Ready(context.Context) bool { return !s.gate.leaving.Load() && s.ready() }

// Leave makes the gateway not ready. It works as before, because those that
// connect to it do not know yet.
func (s *Server) Leave() { s.gate.leaving.Store(true) }

func (s *Server) ready() bool {
	return !s.gate.draining.Load() && s.ctx.Err() == nil
}

// The gate counts upgraded sockets through the end of their handler. A clock
// deadline applies to in-flight work, never to the number of idle observers.
func (s *Server) admit(r *http.Request, w http.ResponseWriter) (func(), bool) {
	var counter *atomic.Int64
	var limit int
	switch path := r.URL.Path; {
	case path == browserPath:
		counter, limit = &s.gate.windows, s.cfg.MaxWindows
	case path == publishPath:
		// Leave a bounded handshake allowance for a writer reconnecting
		// at full capacity. activateWriter enforces the operation limit.
		counter, limit = &s.gate.publishers, min(s.cfg.MaxPublishers, math.MaxInt-16)+16
	case path == devicegateway.WorkerPath || path == "/api/exec/open":
		counter, limit = &s.gate.activeRPC, s.cfg.MaxPublishers
	case path == "/ws" || strings.HasSuffix(path, "/sessions"):
		// The Device Hub bounds what these wait for, before it reads anything.
		if s.ready() {
			return nil, true
		}
	default:
		return nil, true
	}
	if counter != nil && s.ready() {
		live := counter.Add(1)
		if live <= int64(limit) && s.ready() {
			return func() { counter.Add(-1) }, true
		}
		counter.Add(-1)
	}
	s.gate.overload.Add(1)
	devicegateway.Refuse(w, r)
	return nil, false
}

// Drain stops accepting new sessions and dispatches. In-flight sends and
// callbacks keep their original route. Devices that nothing is under way with are
// disconnected, so that they can be called by way of another replica. Close
// cancels any remaining sockets. Whoever loses one connects again.
func (s *Server) Drain(ctx context.Context) error {
	s.gate.draining.Store(true)
	if s.devices != nil {
		s.devices.Drain()
	}
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	for {
		if s.gate.publishers.Load() == 0 && s.gate.activeRPC.Load() == 0 &&
			(s.devices == nil || s.devices.Stats().Pending == 0) {
			return nil
		}
		select {
		case <-s.ctx.Done():
			return nil
		case <-ctx.Done():
			return ctx.Err()
		case <-tick.C:
		}
	}
}
