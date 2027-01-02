// Command gateway runs the standalone Agent Gateway.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/go-jose/go-jose/v4"

	"github.com/lobehub/lobehub/go/internal/bridge"

	"github.com/lobehub/lobehub/go/internal/agentgateway"
	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/settings"
	"github.com/lobehub/lobehub/go/pkg/mtls"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
	"github.com/lobehub/lobehub/go/pkg/verify"
)

// A platform that gives a process a minute before it kills it has to be enough.
// After the notice come leaves, then closes.
const (
	leaves = 25 * time.Second
	closes = 10 * time.Second
	limit  = 55 * time.Second
)

func main() { start(shutdown.Plan{Notice: shutdown.Notice, Limit: limit}) }

func start(plan shutdown.Plan) {
	about := observe.Info{
		Service: "gateway", Deployment: settings.DeploymentID(), Release: os.Getenv("AGENT_RUNTIME_RELEASE"), Version: settings.Version(),
	}
	slog.SetDefault(observe.NewLogger(os.Stderr, about))
	if err := run(plan.OnSignal(), observe.NewRegistry(about), announce); err != nil {
		slog.Error("gateway stopped", "error", err)
		os.Exit(1)
	}
}

// ticketKeys are what the tickets are checked with. The OIDC service signs them,
// or LobeHub Server in a deployment without it.
func ticketKeys() (*verify.Verifier, error) {
	service, token, published := os.Getenv("OIDC_SERVICE_URL"), os.Getenv("OIDC_SERVICE_TOKEN"), os.Getenv("AGENT_RUNTIME_GATEWAY_JWKS_URL")
	client := &http.Client{Transport: shutdown.Transport(), CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	var fetch verify.Fetch
	switch {
	case (service == "") == (published == ""):
		return nil, errors.New("set either OIDC_SERVICE_URL, or AGENT_RUNTIME_GATEWAY_JWKS_URL without the OIDC service")
	case service != "" && token == "":
		return nil, errors.New("OIDC_SERVICE_TOKEN is missing")
	case service != "":
		fetch = verify.InternalKeys(verify.Client(client, service, token))
	default:
		var err error
		if fetch, err = verify.PublishedKeys(client, published); err != nil {
			return nil, fmt.Errorf("AGENT_RUNTIME_GATEWAY_JWKS_URL: %w", err)
		}
	}
	return verify.New(func(ctx context.Context) (jose.JSONWebKeySet, error) {
		set, err := fetch(ctx)
		if err != nil {
			slog.Warn("the public keys of the gateway tickets could not be loaded", "error", err)
		}
		return set, err
	}), nil
}

func serving(handler http.Handler) *http.Server {
	return &http.Server{
		Handler: handler, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second,
		MaxHeaderBytes: 32 << 10,
	}
}

// ports are where a gateway listens. Without a port of its own for clients and
// devices, public is nil. Without a certificate, internal is.
type ports struct{ main, public, internal net.Listener }

func announce(open ports) {
	slog.Info("starting gateway", "addr", open.main.Addr().String())
	if open.public != nil {
		slog.Info("clients and devices connect here", "addr", open.public.Addr().String())
	}
	if open.internal != nil {
		slog.Info("services with a certificate connect here", "addr", open.internal.Addr().String())
	}
}

// outside is the main port of a gateway whose workers all have a certificate:
// clients and devices, and the health check of a load balancer.
func outside(gw *agentgateway.Server) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /healthz", gw)
	mux.Handle("/", gw.Public())
	return mux
}

// run serves until the stop, and then what has begun. It calls listening once its ports are open, whose
// numbers the system chooses for an address with port 0.
func run(stop *shutdown.Stop, registry *observe.Registry, listening func(ports)) error {
	keys, err := ticketKeys()
	if err != nil {
		return err
	}
	certificate, internal, err := mtls.FromEnv(os.Getenv)
	if err != nil {
		return err
	}
	if certificate != nil {
		defer internal.Close()
		certificate.Register(registry.Registerer())
		// Also while the last connections end.
		life, end := context.WithCancel(context.Background())
		defer end()
		go certificate.Watch(life)
	}
	cfg := agentgateway.Config{
		Keys:               keys,
		ServiceToken:       os.Getenv("AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN"),
		AdminToken:         os.Getenv("AGENT_RUNTIME_GATEWAY_ADMIN_TOKEN"),
		CheckpointRedisURL: os.Getenv("AGENT_RUNTIME_REDIS_URL"), DeploymentID: settings.DeploymentID(),
		ReceiptToken: os.Getenv("AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN"),
		GrantToken:   os.Getenv("AGENT_RUNTIME_DEVICE_GRANT_TOKEN"),
		HostURL:      os.Getenv("AGENT_RUNTIME_HOST_URL"),
		Metrics:      registry,
		Certificate:  certificate,
		Version:      settings.Version(),
	}
	for name, target := range map[string]*uint64{"AGENT_RUNTIME_AGENT_ROUTE_VERSION": &cfg.AgentRouteVersion, "AGENT_RUNTIME_DEVICE_ROUTE_VERSION": &cfg.DeviceRouteVersion} {
		if raw := os.Getenv(name); raw != "" {
			n, err := strconv.ParseUint(raw, 10, 53)
			if err != nil || n == 0 {
				return errors.New("invalid " + name)
			}
			*target = n
		}
	}
	for name, target := range map[string]*int{"AGENT_RUNTIME_GATEWAY_MAX_WINDOWS": &cfg.MaxWindows, "AGENT_RUNTIME_GATEWAY_MAX_PUBLISHERS": &cfg.MaxPublishers} {
		if raw := os.Getenv(name); raw != "" {
			n, err := strconv.Atoi(raw)
			if err != nil || n < 1 {
				return errors.New("invalid " + name)
			}
			*target = n
		}
	}
	if origins := os.Getenv("AGENT_RUNTIME_GATEWAY_ALLOWED_ORIGINS"); origins != "" {
		cfg.AllowedOrigins = strings.Split(origins, ",")
	}
	redisURL, peers := os.Getenv("AGENT_RUNTIME_GATEWAY_REDIS_URL"), os.Getenv("AGENT_RUNTIME_GATEWAY_PEERS")
	instanceID, peerToken := os.Getenv("AGENT_RUNTIME_GATEWAY_INSTANCE_ID"), os.Getenv("AGENT_RUNTIME_GATEWAY_PEER_TOKEN")
	if redisURL != "" || peers != "" || instanceID != "" || peerToken != "" {
		cfg.Cluster = &agentgateway.ClusterConfig{RedisURL: redisURL, DeploymentID: cfg.DeploymentID, InstanceID: instanceID, PeerToken: peerToken}
		if peers != "" && json.Unmarshal([]byte(peers), &cfg.Cluster.Peers) != nil {
			return errors.New("AGENT_RUNTIME_GATEWAY_PEERS must map instance IDs to internal origins")
		}
	}
	mark, err := bridge.Secret(os.Getenv(bridge.Env))
	if err != nil {
		return err
	}
	for role, target := range map[string]**bridge.Config{"agent": &cfg.AgentBridge, "device": &cfg.DeviceBridge} {
		prefix := "AGENT_RUNTIME_" + strings.ToUpper(role) + "_BRIDGE_"
		url, token := os.Getenv(prefix+"URL"), os.Getenv(prefix+"TOKEN")
		if url != "" || token != "" {
			*target = &bridge.Config{Role: role, URL: url, Token: token, Version: bridge.RouteVersion, RequestSecret: mark}
		}
	}
	gw, err := agentgateway.New(cfg)
	if err != nil {
		return err
	}
	defer gw.Close()
	addr := os.Getenv("AGENT_RUNTIME_GATEWAY_ADDR")
	if addr == "" {
		addr = ":8081"
	}
	open := ports{internal: internal}
	if open.main, err = net.Listen("tcp", addr); err != nil {
		return err
	}
	defer open.main.Close()
	var everything http.Handler = gw
	if cfg.ServiceToken == "" {
		everything = outside(gw)
	}
	listeners, servers := []net.Listener{open.main}, []*http.Server{serving(everything)}
	if addr := os.Getenv("AGENT_RUNTIME_GATEWAY_PUBLIC_ADDR"); addr != "" {
		if open.public, err = net.Listen("tcp", addr); err != nil {
			return err
		}
		defer open.public.Close()
		listeners, servers = append(listeners, open.public), append(servers, serving(gw.Public()))
	}
	if internal != nil {
		listeners, servers = append(listeners, internal), append(servers, serving(gw.Internal()))
	}
	// Ready means that the ports above are open.
	quiet, err := registry.Listen(os.Getenv(observe.Addr), stop.Ready(gw.Ready), slog.Default())
	if err != nil {
		return err
	}
	defer quiet()
	listening(open)
	// The gateway also carries what the workers publish, so it starts without the
	// keys. Until it has them it turns clients and devices away.
	go func() { _ = keys.Load(stop.Closing()) }()
	for i, server := range servers {
		stop.Serve(listeners[i], server)
	}
	context.AfterFunc(stop.Told(), gw.Leave)
	<-stop.Closing().Done()
	drain, finish := context.WithTimeout(context.Background(), leaves)
	defer finish()
	if err := gw.Drain(drain); err != nil {
		slog.Warn("the gateway leaves although not all connections have ended")
	}
	// Cancel idle native task streams before HTTP waits for their handlers.
	return errors.Join(stop.Err(), gw.Close(), stop.Close(closes))
}
