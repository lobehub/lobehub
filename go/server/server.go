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
	"github.com/lobehub/lobehub/go/gen/lobehub/hello/v1/hellov1connect"
	"github.com/lobehub/lobehub/go/hello"
)

const (
	maxMessageBytes = 4 << 20
	shutdownGrace   = 10 * time.Second
)

// Run serves until the process is told to stop. A main package calls it with
// the slots of its deployment.
func Run(slots business.Slots) {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stderr, nil)))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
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
		return err
	}
	defer pool.Close()
	handler, err := Handler(slots, config.Credentials, pool)
	if err != nil {
		return err
	}
	listener, err := net.Listen("tcp", config.Addr)
	if err != nil {
		return err
	}
	return serve(ctx, listener, handler)
}

// serve lets requests finish when ctx ends.
func serve(ctx context.Context, listener net.Listener, handler http.Handler) error {
	s := &http.Server{Handler: handler, ReadHeaderTimeout: 10 * time.Second}
	stopped := make(chan error, 1)
	go func() {
		<-ctx.Done()
		grace, cancel := context.WithTimeout(context.WithoutCancel(ctx), shutdownGrace)
		defer cancel()
		stopped <- s.Shutdown(grace)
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
	rpc.Handle(hellov1connect.NewHelloServiceHandler(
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
