// Package server runs LobeHub's Go services in one process.
package server

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/caller"
	"github.com/lobehub/lobehub/go/gen/lobehub/hello/v1alpha1/hellov1alpha1connect"
	"github.com/lobehub/lobehub/go/hello"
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
	// grace is how long requests may go on after the process is told to stop.
	grace time.Duration
}

var defaultTimeouts = timeouts{read: 30 * time.Second, handle: 30 * time.Second, write: time.Minute, grace: 10 * time.Second}

// Run serves until the process is told to stop. A main package calls it with
// the slots of its deployment.
func Run(slots business.Slots) {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stderr, nil)))
	signalled, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	// A second signal ends the process at once, from before the ports close.
	context.AfterFunc(signalled, func() {
		stop()
		cancel()
	})
	if err := run(ctx, slots); err != nil {
		slog.Error("stopped", "error", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, slots business.Slots) error {
	config, err := ConfigFromEnv(os.Getenv)
	if err != nil {
		return err
	}
	pool, err := pgxpool.New(ctx, config.DatabaseURL)
	if err != nil {
		// The cause can repeat the password.
		return errors.New("the address of the database is not valid")
	}
	defer closePool(pool)
	handler, err := Handler(slots, config.Credentials, pool)
	if err != nil {
		return err
	}
	listener, err := net.Listen("tcp", config.Addr)
	if err != nil {
		return err
	}
	return serve(ctx, listener, handler, defaultTimeouts)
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

// serve cancels requests that take too long. It lets the others finish when ctx
// ends, for as long as the grace period.
func serve(ctx context.Context, listener net.Listener, handler http.Handler, limits timeouts) error {
	bounded := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), limits.handle)
		defer cancel()
		handler.ServeHTTP(w, r.WithContext(ctx))
	})
	s := &http.Server{Handler: bounded, ReadTimeout: limits.read, WriteTimeout: limits.write, IdleTimeout: 2 * time.Minute}
	stopped := make(chan error, 1)
	go func() {
		<-ctx.Done()
		grace, cancel := context.WithTimeout(context.WithoutCancel(ctx), limits.grace)
		defer cancel()
		err := s.Shutdown(grace)
		if err != nil {
			_ = s.Close()
		}
		stopped <- err
	}()
	slog.Info("listening", "addr", listener.Addr().String())
	if err := s.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return <-stopped
}

// Handler serves every internal API. Only the health checks are open to
// requests without a credential.
func Handler(slots business.Slots, credentials caller.Credentials, pool *pgxpool.Pool) (http.Handler, error) {
	if err := slots.Validate(); err != nil {
		return nil, err
	}
	rpc := http.NewServeMux()
	rpc.Handle(hellov1alpha1connect.NewHelloServiceHandler(
		&hello.Service{DB: pool, Slots: slots},
		connect.WithReadMaxBytes(maxMessageBytes),
	))

	mux := http.NewServeMux()
	mux.Handle("/", credentials.Require(rpc))
	mux.HandleFunc("GET /healthz", func(http.ResponseWriter, *http.Request) {})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := pool.Ping(ctx); err != nil {
			slog.WarnContext(ctx, "not ready", "error", err)
			http.Error(w, "the database did not answer", http.StatusServiceUnavailable)
		}
	})
	return mux, nil
}
