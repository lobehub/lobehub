// Package server answers LobeHub's clients with ConnectRPC, gRPC and gRPC-Web.
package server

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"time"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
	"github.com/redis/go-redis/v9/maintnotifications"

	"github.com/lobehub/lobehub/go/gen/lobehub/api/v1/apiv1connect"
	"github.com/lobehub/lobehub/go/pkg/api/devicekey"
	"github.com/lobehub/lobehub/go/pkg/api/identity"
	"github.com/lobehub/lobehub/go/pkg/api/passkey"
	"github.com/lobehub/lobehub/go/pkg/api/stats"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
)

// Prefix is where clients find the services. The gateway sends what is below it
// to this service, and the main server too where there is no such gateway. Other
// services in the cluster leave it out, because gRPC has no place for it.
const Prefix = "/rpc"

const maxMessageBytes = 1 << 20

// redisTimeout is for a connection, and for each command.
const redisTimeout = 3 * time.Second

type timeouts struct {
	// read bounds a whole request, so a client cannot hold a connection by never
	// finishing its body.
	read time.Duration
	// handle bounds the answer. The numbers of a busy account take a while.
	handle time.Duration
	// write bounds the time until the answer is sent.
	write time.Duration
	// grace is how long requests may go on after the port is closed. It is more
	// than handle, so that each gets its answer.
	grace time.Duration
	// idle is how long a connection may wait for its next request.
	idle time.Duration
}

var defaultTimeouts = timeouts{read: 30 * time.Second, handle: time.Minute, write: 90 * time.Second, grace: 65 * time.Second, idle: 2 * time.Minute}

// Run serves until the process is told to stop, as package shutdown describes.
// The platform has to give the process 90 seconds.
func Run() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stderr, nil)))
	plan := shutdown.Plan{Notice: shutdown.Notice, Limit: 85 * time.Second}
	if err := run(plan.OnSignal()); err != nil {
		slog.Error("stopped", "error", err)
		os.Exit(1)
	}
}

func run(stop *shutdown.Stop) error {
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

	// Not among what the process needs to be ready: without it only the device
	// keys fail.
	devices := openRedis(config.Redis)
	if devices != nil {
		defer func() { _ = devices.Close() }()
	}

	measured := newMetrics(pool)
	transport := shutdown.Transport()
	who := identity.New(&http.Client{Transport: transport, Timeout: 10 * time.Second}, config.OIDCURL, config.OIDCToken, config.Website, pool)
	health := untilTold(stop, map[string]check{"the database": pool.Ping, "the OIDC service": who.Ready})
	if config.MetricsAddr != "" {
		listener, err := net.Listen("tcp", config.MetricsAddr)
		if err != nil {
			return err
		}
		mux := http.NewServeMux()
		mux.Handle("GET /healthz", health)
		mux.Handle("GET /readyz", health)
		mux.Handle("GET /metrics", measured.handler())
		monitoring := newServer(mux, defaultTimeouts)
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
	listener, err := net.Listen("tcp", config.Addr)
	if err != nil {
		return err
	}
	mux := http.NewServeMux()
	mux.Handle("GET /healthz", health)
	mux.Handle("GET /readyz", health)
	mux.Handle("/", New(pool, devices, who, measured, time.Now))
	stop.Serve(listener, newServer(mux, limits))
	slog.Info("listening", "addr", listener.Addr().String())
	<-stop.Closing().Done()
	return errors.Join(stop.Err(), stop.Close(limits.grace))
}

// openRedis connects with the first command, and returns nil without options.
func openRedis(options *redis.Options) *redis.Client {
	if options == nil {
		return nil
	}
	options.DialTimeout = redisTimeout
	options.ReadTimeout = redisTimeout
	options.WriteTimeout = redisTimeout
	options.PoolTimeout = redisTimeout
	options.ContextTimeoutEnabled = true
	// A command that is repeated after its answer was lost finds the challenge used.
	options.MaxRetries = -1
	options.MaintNotificationsConfig = &maintnotifications.Config{Mode: maintnotifications.ModeDisabled}
	return redis.NewClient(options)
}

// New answers the services, below Prefix and without it. Without devices,
// DeviceKeyService is not offered.
func New(pool *pgxpool.Pool, devices *redis.Client, who *identity.Interceptor, measured *Metrics, now func() time.Time) http.Handler {
	options := []connect.HandlerOption{
		connect.WithReadMaxBytes(maxMessageBytes),
		// The first one is outermost, and so also counts who is refused.
		connect.WithInterceptors(measured, hideErrors(), who),
	}
	services := http.NewServeMux()
	services.Handle(apiv1connect.NewDeviceKeyServiceHandler(devicekey.New(devices, now), options...))
	services.Handle(apiv1connect.NewPasskeyServiceHandler(passkey.New(pool), options...))
	services.Handle(apiv1connect.NewStatsServiceHandler(stats.New(pool, now), options...))

	mux := http.NewServeMux()
	mux.Handle(Prefix+"/", http.StripPrefix(Prefix, services))
	mux.Handle("/", services)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// What a user may see belongs into no cache on the way.
		w.Header().Set("Cache-Control", "no-store")
		mux.ServeHTTP(w, r)
	})
}

// hideErrors logs what a handler did not expect, such as an error of the
// database, and tells the client only that it failed.
func hideErrors() connect.Interceptor {
	return connect.UnaryInterceptorFunc(func(next connect.UnaryFunc) connect.UnaryFunc {
		return func(ctx context.Context, r connect.AnyRequest) (connect.AnyResponse, error) {
			answer, err := next(ctx, r)
			if err == nil || errors.As(err, new(*connect.Error)) {
				return answer, err
			}
			switch {
			case errors.Is(ctx.Err(), context.Canceled):
				return nil, connect.NewError(connect.CodeCanceled, errors.New("the client has gone away"))
			case errors.Is(ctx.Err(), context.DeadlineExceeded):
				return nil, connect.NewError(connect.CodeDeadlineExceeded, errors.New("this took too long"))
			}
			slog.ErrorContext(ctx, "a call failed", "procedure", r.Spec().Procedure, "error", err)
			return nil, connect.NewError(connect.CodeInternal, errors.New("something went wrong"))
		}
	})
}

// check returns an error when something that requests need is missing.
type check func(context.Context) error

// untilTold answers the probes. It is not ready any more once the process is
// told to stop.
func untilTold(stop *shutdown.Stop, needs map[string]check) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/readyz" {
			return
		}
		if stop.Told().Err() != nil {
			http.Error(w, "this process stops", http.StatusServiceUnavailable)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		for name, missing := range needs {
			if err := missing(ctx); err != nil {
				slog.WarnContext(ctx, "not ready", "error", err)
				http.Error(w, name+" did not answer", http.StatusServiceUnavailable)
				return
			}
		}
	})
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

// newServer cancels requests that take too long. It takes HTTP/2 without TLS
// too, which gRPC needs.
func newServer(handler http.Handler, limits timeouts) *http.Server {
	bounded := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), limits.handle)
		defer cancel()
		handler.ServeHTTP(w, r.WithContext(ctx))
	})
	protocols := new(http.Protocols)
	protocols.SetHTTP1(true)
	protocols.SetUnencryptedHTTP2(true)
	return &http.Server{Handler: bounded, Protocols: protocols, ReadTimeout: limits.read, WriteTimeout: limits.write, IdleTimeout: limits.idle}
}
