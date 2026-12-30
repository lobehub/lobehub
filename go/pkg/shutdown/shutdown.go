// Package shutdown is how a service stops without losing a request.
//
// Those that send requests to a process learn only some time after it that it
// stops: a load balancer probes it every few seconds, and another process finds
// it by a name whose addresses change late. So a process that is told to stop
//
//  1. is not ready any more, and says on each connection that it is the last
//     request there,
//  2. takes requests as before for as long as Notice,
//  3. and then takes no new ones, finishes those that it has, and ends.
//
// It ends at the latest after Plan.Limit, whatever is left.
package shutdown

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// Notice is how long a process that is told to stop takes requests as before.
// It is what three probes take that are five seconds apart, after which a load
// balancer with the usual settings sends nothing more. Where the platform tells
// everybody by itself, such as Kubernetes, it takes a few seconds.
const Notice = 15 * time.Second

// KeepIdle is how long a client of these services may keep a connection that it
// does not use. When Notice is over a server closes such connections, and a
// request that is just being sent on one is lost. A client that closes them
// much earlier never sends one there.
const KeepIdle = 4 * time.Second

// Transport is http.DefaultTransport for a client of these services.
func Transport() *http.Transport {
	it := http.DefaultTransport.(*http.Transport).Clone()
	it.IdleConnTimeout = KeepIdle
	return it
}

// repeated is how long after the first signal another one can still belong to
// the same stop. A terminal sends one to each process, and the parent of a
// process passes on its own.
const repeated = time.Second

// Plan is how a service stops.
type Plan struct {
	// Notice is the constant with this name, but in a process that nobody sends
	// requests to.
	Notice time.Duration
	// Limit is when the process ends even if something is not done, counted from
	// the signal. It has to be less than what the platform waits before it kills
	// the process. Zero is no limit.
	Limit time.Duration
}

// Stop tells the parts of a process how far its end is.
type Stop struct {
	plan          Plan
	told, closing context.Context
	tell, close   context.CancelFunc
	once          sync.Once
	requests      atomic.Int64
	mu            sync.Mutex
	err           error
	servers       []*http.Server
}

// New returns a stop that begins when ctx ends.
func New(ctx context.Context, plan Plan) *Stop {
	s := &Stop{plan: plan}
	s.told, s.tell = context.WithCancel(context.WithoutCancel(ctx))
	s.closing, s.close = context.WithCancel(context.WithoutCancel(ctx))
	context.AfterFunc(ctx, func() { s.Tell(nil) })
	return s
}

// OnSignal returns a stop that begins with SIGTERM or an interrupt.
//
// A second SIGTERM changes nothing. Whoever stops a service may send it twice,
// and what is under way must still get done. A second interrupt is a person who
// does not want to wait, and ends the process at once.
func (p Plan) OnSignal() *Stop {
	s := New(context.Background(), p)
	signals := make(chan os.Signal, 4)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	go func() {
		var first time.Time
		for it := range signals {
			switch {
			case first.IsZero():
				first = time.Now()
				slog.Info("told to stop", "signal", it.String())
				s.Tell(nil)
			case it == os.Interrupt && time.Since(first) >= repeated:
				slog.Error("interrupted again, so this process ends at once", "requests", s.requests.Load())
				os.Exit(1)
			default:
				slog.Info("told to stop again, which changes nothing", "signal", it.String())
			}
		}
	}()
	return s
}

// Tell begins the stop. An error is why the process cannot go on, and what Err
// returns. Only the first call begins it.
func (s *Stop) Tell(err error) {
	if err != nil {
		s.mu.Lock()
		s.err = errors.Join(s.err, err)
		s.mu.Unlock()
	}
	s.once.Do(func() {
		s.tell()
		if s.plan.Limit > 0 {
			time.AfterFunc(s.plan.Limit, func() {
				slog.Error("this process ends although it is not done", "after", s.plan.Limit.String(), "requests", s.requests.Load())
				os.Exit(1)
			})
		}
		if s.plan.Notice <= 0 {
			s.close()
			return
		}
		slog.Info("not ready any more, and closes later", "after", s.plan.Notice.String())
		time.AfterFunc(s.plan.Notice, s.close)
	})
}

// Err is why the process had to leave, or nil when somebody asked it to.
func (s *Stop) Err() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.err
}

// Told ends with the first signal. Work that others can do as well, and that
// nobody waits for, should not begin after it.
func (s *Stop) Told() context.Context { return s.told }

// Closing ends when nobody should send requests any more.
func (s *Stop) Closing() context.Context { return s.closing }

// Ready is ready until the process is told to stop.
func (s *Stop) Ready(ready func(context.Context) bool) func(context.Context) bool {
	return func(ctx context.Context) bool { return s.told.Err() == nil && ready(ctx) }
}

// Serve answers on a port until Close. When the port closes before, the process
// has to leave.
func (s *Stop) Serve(listener net.Listener, server *http.Server) {
	next := server.Handler
	server.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.requests.Add(1)
		defer s.requests.Add(-1)
		// The client opens its next connection to a process that stays. For HTTP/2
		// the server makes a GOAWAY of it. A connection that is upgraded has a header
		// of its own.
		if s.told.Err() != nil && r.Header.Get("Upgrade") == "" {
			w.Header().Set("Connection", "close")
		}
		next.ServeHTTP(w, r)
	})
	s.mu.Lock()
	s.servers = append(s.servers, server)
	s.mu.Unlock()
	go func() {
		if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
			slog.Error("a port closed", "addr", listener.Addr().String(), "error", err)
			s.Tell(err)
		}
	}()
}

// Close closes the ports of Serve and waits for their requests. It cuts those
// off that take longer than the limit.
func (s *Stop) Close(limit time.Duration) error {
	s.mu.Lock()
	servers := s.servers
	s.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), limit)
	defer cancel()
	ended := make(chan error, len(servers))
	for _, it := range servers {
		go func() {
			err := it.Shutdown(ctx)
			if err != nil {
				_ = it.Close()
			}
			ended <- err
		}()
	}
	var err error
	for range servers {
		err = errors.Join(err, <-ended)
	}
	if err != nil {
		return fmt.Errorf("requests did not end within %s: %w", limit, err)
	}
	return nil
}
