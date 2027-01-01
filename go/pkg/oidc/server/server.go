// Package server runs LobeHub's Go services in one process.
package server

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"connectrpc.com/connect"
	"github.com/go-jose/go-jose/v4"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/connector"
	"github.com/lobehub/lobehub/go/pkg/oidc/internal/host"
	"github.com/lobehub/lobehub/go/pkg/oidc/internal/metrics"
	"github.com/lobehub/lobehub/go/pkg/oidc/internal/rpc"
	"github.com/lobehub/lobehub/go/pkg/oidc/keys"
	"github.com/lobehub/lobehub/go/pkg/oidc/provider"
	"github.com/lobehub/lobehub/go/pkg/oidc/store"
	"github.com/lobehub/lobehub/go/pkg/oidc/tokens"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
)

const maxMessageBytes = 4 << 20

type timeouts struct {
	// read bounds a whole request, so a client cannot hold a connection by
	// never finishing its body.
	read time.Duration
	// handle bounds the answer, so a query cannot hold a database connection
	// forever for a caller that set no deadline.
	handle time.Duration
	// write bounds the time until the answer is sent, so a client cannot hold a
	// connection by not reading it.
	write time.Duration
	// grace is how long requests may go on after the ports are closed. It is more
	// than handle, so that each gets its answer.
	grace time.Duration
	// idle is how long a connection may wait for its next request.
	idle time.Duration
}

var defaultTimeouts = timeouts{read: 30 * time.Second, handle: 30 * time.Second, write: time.Minute, grace: 35 * time.Second, idle: 2 * time.Minute}

// Run serves until the process is told to stop, as package shutdown describes. A
// main package calls it with the slots of its deployment. The platform has to
// give the process a minute.
func Run(slots business.Slots) {
	start(slots, shutdown.Plan{Notice: shutdown.Notice, Limit: 55 * time.Second})
}

func start(slots business.Slots, plan shutdown.Plan) {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stderr, nil)))
	if err := run(plan.OnSignal(), slots); err != nil {
		slog.Error("stopped", "error", err)
		os.Exit(1)
	}
}

func run(stop *shutdown.Stop, slots business.Slots) error {
	config, err := ConfigFromEnv(os.Getenv)
	if err != nil {
		return err
	}
	pool, err := pgxpool.New(context.Background(), config.DatabaseURL)
	if err != nil {
		// The cause can repeat the password.
		return errors.New("the address of the database is not valid")
	}
	defer closePool(pool)
	handlers, err := New(slots, config, pool)
	if err != nil {
		return err
	}
	internal := untilTold(stop, handlers.Internal)
	ports := []port{{config.Addr, internal}}
	if config.PublicAddr != "" {
		ports = append(ports, port{config.PublicAddr, handlers.Public})
	}
	if config.MetricsAddr != "" {
		listener, err := net.Listen("tcp", config.MetricsAddr)
		if err != nil {
			return err
		}
		mux := http.NewServeMux()
		mux.Handle("GET /healthz", internal)
		mux.Handle("GET /readyz", internal)
		mux.Handle("/", handlers.Metrics)
		monitoring := server(mux, defaultTimeouts)
		// Until the process ends, so that the platform sees one that works.
		defer func() { _ = monitoring.Close() }()
		go func() {
			if err := monitoring.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
				slog.Error("metrics are not served any more", "error", err)
			}
		}()
		slog.Info("listening", "addr", listener.Addr().String())
	}
	limits := defaultTimeouts
	limits.idle = config.KeepAlive
	return serveAll(stop, ports, limits)
}

// untilTold is not ready any more once the process is told to stop.
func untilTold(stop *shutdown.Stop, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/readyz" && stop.Told().Err() != nil {
			http.Error(w, "this process stops", http.StatusServiceUnavailable)
			return
		}
		next.ServeHTTP(w, r)
	})
}

type port struct {
	addr    string
	handler http.Handler
}

// serveAll serves until the stop, which begins when one port fails.
func serveAll(stop *shutdown.Stop, ports []port, limits timeouts) error {
	for _, it := range ports {
		listener, err := net.Listen("tcp", it.addr)
		if err != nil {
			return errors.Join(err, stop.Close(limits.grace))
		}
		stop.Serve(listener, server(it.handler, limits))
		slog.Info("listening", "addr", listener.Addr().String())
	}
	<-stop.Closing().Done()
	return errors.Join(stop.Err(), stop.Close(limits.grace))
}

// closePool ends the connections to the database. The pool waits for one that
// is being opened, however long the database takes, and the process does not.
func closePool(pool *pgxpool.Pool) {
	closed := make(chan struct{})
	go func() {
		pool.Close()
		close(closed)
	}()
	select {
	case <-closed:
	case <-time.After(time.Second):
	}
}

// server cancels requests that take too long.
func server(handler http.Handler, limits timeouts) *http.Server {
	bounded := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), limits.handle)
		defer cancel()
		handler.ServeHTTP(w, r.WithContext(ctx))
	})
	return &http.Server{Handler: bounded, ReadTimeout: limits.read, WriteTimeout: limits.write, IdleTimeout: limits.idle}
}

// Handlers answer the ports.
type Handlers struct {
	// Internal is for LobeHub's own services. Only the health checks are open to
	// requests without a credential.
	Internal http.Handler
	// Public is the service's own domain.
	Public http.Handler
	// Metrics is for Prometheus, and open to whoever reaches the port.
	Metrics http.Handler
}

func New(slots business.Slots, config Config, pool *pgxpool.Pool) (*Handlers, error) {
	if err := slots.Validate(); err != nil {
		return nil, err
	}
	measured := metrics.New(pool)
	slots.Usage = measured.Usage(slots.Usage)
	state := store.New(pool)
	oidc, err := provider.New(config.Provider, state, host.New(config.HostURL, config.HostToken), slots)
	if err != nil {
		return nil, err
	}

	registry, err := tokens.New(config.Provider.Deployment, slots.TokenTypes)
	if err != nil {
		return nil, err
	}

	deployment := config.Provider.Deployment.Keys.Public()
	internals := registry.Keys()
	var logins jose.JSONWebKeySet
	for _, it := range oidc.Issuers() {
		if logins, err = keys.Merge(logins, it.Keys.Public()); err != nil {
			return nil, err
		}
	}
	if _, err := keys.Merge(deployment, internals, logins); err != nil {
		return nil, err
	}
	// The main service takes the keys that GetInternalKeys and GetLoginKeys both
	// return for the deployment's own, and trusts only those for tokens that do not
	// say what they are (src/libs/oidc-provider/tokenKeys.ts).
	if !keys.Covers(logins, deployment) || !keys.Covers(internals, deployment) {
		return nil, errors.New("a login issuer and the internal tokens have to keep the keys of JWKS_KEY")
	}
	for _, key := range logins.Keys {
		if len(internals.Key(key.KeyID)) > 0 && len(deployment.Key(key.KeyID)) == 0 {
			return nil, fmt.Errorf("the key %q is not in JWKS_KEY, so it cannot sign both logins and internal tokens", key.KeyID)
		}
	}

	internal, forwarded, public := http.NewServeMux(), http.NewServeMux(), http.NewServeMux()
	rpc.Mount(internal, state, oidc, config.Provider, registry, config.Website, slots.Usage, connect.WithReadMaxBytes(maxMessageBytes))
	mounts := business.Mounts{Public: public, Forwarded: forwarded, Internal: internal}
	if err := slots.Routes(config.Provider.Deployment, mounts); err != nil {
		return nil, err
	}
	// Below "/", so that a slot can replace the document.
	own := http.NewServeMux()
	own.Handle("GET "+connector.DocumentPath, connector.Describe(config.Provider.Deployment.AppURL))
	own.Handle("/", oidc.Forwarded())
	forwarded.Handle("/", metrics.Named(own))
	if config.Provider.Deployment.PublicURL != nil {
		public.Handle("/", oidc.Direct())
	}

	calls, requests := config.Credentials.Require(metrics.Named(internal)), config.Credentials.RequireForwarder(metrics.Named(forwarded))
	mux := http.NewServeMux()
	mux.Handle("/", measured.Watch("internal", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Both ways in check the credential. The path only decides which one.
		if strings.HasPrefix(r.URL.Path, "/lobehub.") {
			calls.ServeHTTP(w, r)
		} else {
			requests.ServeHTTP(w, r)
		}
	})))
	mux.HandleFunc("GET /healthz", func(http.ResponseWriter, *http.Request) {})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := pool.Ping(ctx); err != nil {
			slog.WarnContext(ctx, "not ready", "error", err)
			http.Error(w, "the database did not answer", http.StatusServiceUnavailable)
		}
	})
	// The probes are not measured.
	open := http.NewServeMux()
	open.HandleFunc("GET /healthz", func(http.ResponseWriter, *http.Request) {})
	open.Handle("/", measured.Watch("public", withoutOwnHeaders(metrics.Named(public))))
	return &Handlers{Internal: mux, Public: open, Metrics: measured.Handler()}, nil
}

// withoutOwnHeaders removes what only the main service may say about a request.
func withoutOwnHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for name := range r.Header {
			if strings.HasPrefix(name, "X-Lobe-Oidc-") {
				r.Header.Del(name)
			}
		}
		next.ServeHTTP(w, r)
	})
}
