package observe

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// Addr is the variable that names another port for metrics than defaultAddr,
// for several programs on one computer.
const Addr = "AGENT_RUNTIME_METRICS_ADDR"

const defaultAddr = ":9090"

// Registry holds the metrics of one process.
type Registry struct{ all *prometheus.Registry }

// NewRegistry begins with the usual numbers of a Go process, and with
// agent_runtime_build_info, which names what runs here.
func NewRegistry(info Info) *Registry {
	r := &Registry{all: prometheus.NewRegistry()}
	r.all.MustRegister(collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	build := prometheus.NewGauge(prometheus.GaugeOpts{
		Name: "agent_runtime_build_info", Help: "Always 1. The labels say what this process is.",
		ConstLabels: prometheus.Labels{"service": info.Service, "deployment": info.Deployment, "release": info.Release, "version": info.Version},
	})
	build.Set(1)
	r.Registerer().MustRegister(build)
	return r
}

// Registerer adds the label engine to everything that is registered with it.
func (r *Registry) Registerer() prometheus.Registerer {
	return prometheus.WrapRegistererWith(prometheus.Labels{"engine": Engine}, r.all)
}

// Handler answers a scrape. One metric that cannot be read does not hide the
// others.
func (r *Registry) Handler() http.Handler {
	return promhttp.HandlerFor(r.all, promhttp.HandlerOpts{ErrorHandling: promhttp.ContinueOnError})
}

// Probes answers GET /healthz while the process runs, and GET /readyz while it
// is ready.
func Probes(mux *http.ServeMux, ready func(context.Context) bool) {
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if !ready(ctx) {
			http.Error(w, "not ready", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
}

// Listen serves GET /metrics and the probes on a port of its own until the
// returned function is called, which is the last thing before the process ends.
// It asks for no credential, so nobody but the monitoring and the platform may
// reach that port. Without an address it is defaultAddr.
func (r *Registry) Listen(addr string, ready func(context.Context) bool, log *slog.Logger) (stop func(), err error) {
	listener, err := net.Listen("tcp", cmp.Or(addr, defaultAddr))
	if err != nil {
		return nil, fmt.Errorf("the port for metrics and probes, which %s can change: %w", Addr, err)
	}
	mux := http.NewServeMux()
	mux.Handle("GET /metrics", r.Handler())
	Probes(mux, ready)
	server := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 30 * time.Second, MaxHeaderBytes: 32 << 10}
	go func() {
		if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
			// The work goes on. The missing scrape is an alert of its own.
			log.Error("metrics and probes are not served any more", "error", err)
		}
	}()
	log.Info("serving metrics and probes", "addr", listener.Addr().String())
	return func() {
		limit, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(limit)
	}, nil
}
