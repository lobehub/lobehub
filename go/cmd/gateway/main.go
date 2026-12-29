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
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/go-jose/go-jose/v4"

	"github.com/lobehub/lobehub/go/agent/bridge"
	"github.com/lobehub/lobehub/go/agent/edge"
	"github.com/lobehub/lobehub/go/agent/settings"
	"github.com/lobehub/lobehub/go/gateway"
	"github.com/lobehub/lobehub/go/observe"
	"github.com/lobehub/lobehub/go/verify"
)

func main() {
	about := observe.Info{
		Service: "gateway", Deployment: settings.DeploymentID(), Release: os.Getenv("AGENT_RUNTIME_RELEASE"), Version: settings.Version(),
	}
	slog.SetDefault(observe.NewLogger(os.Stderr, about))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, observe.NewRegistry(about), announce); err != nil {
		slog.Error("gateway stopped", "error", err)
		os.Exit(1)
	}
}

// ticketKeys are what the tickets are checked with. The OIDC service signs them,
// or LobeHub Server in a deployment without it.
func ticketKeys() (*verify.Verifier, error) {
	service, token, published := os.Getenv("OIDC_SERVICE_URL"), os.Getenv("OIDC_SERVICE_TOKEN"), os.Getenv("AGENT_RUNTIME_GATEWAY_JWKS_URL")
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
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

// announce logs where the gateway listens. Public is nil without a port of its
// own for clients and devices.
func announce(internal, public net.Listener) {
	slog.Info("starting gateway", "addr", internal.Addr().String())
	if public != nil {
		slog.Info("clients and devices connect here", "addr", public.Addr().String())
	}
}

// run serves until ctx ends. It calls listening once its ports are open, whose
// numbers the system chooses for an address with port 0.
func run(ctx context.Context, registry *observe.Registry, listening func(internal, public net.Listener)) error {
	keys, err := ticketKeys()
	if err != nil {
		return err
	}
	cfg := gateway.Config{
		Keys:               keys,
		ServiceToken:       os.Getenv("AGENT_RUNTIME_GATEWAY_SERVICE_TOKEN"),
		AdminToken:         os.Getenv("AGENT_RUNTIME_GATEWAY_ADMIN_TOKEN"),
		CheckpointRedisURL: os.Getenv("AGENT_RUNTIME_REDIS_URL"), DeploymentID: settings.DeploymentID(),
		ReceiptToken: os.Getenv("AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN"),
		GrantToken:   os.Getenv("AGENT_RUNTIME_DEVICE_GRANT_TOKEN"),
		HostURL:      os.Getenv("AGENT_RUNTIME_HOST_URL"),
		Metrics:      registry,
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
		cfg.Cluster = &gateway.ClusterConfig{RedisURL: redisURL, DeploymentID: cfg.DeploymentID, InstanceID: instanceID, PeerToken: peerToken}
		if peers != "" && json.Unmarshal([]byte(peers), &cfg.Cluster.Peers) != nil {
			return errors.New("AGENT_RUNTIME_GATEWAY_PEERS must map instance IDs to internal origins")
		}
	}
	mark, err := edge.Secret(os.Getenv(edge.Env))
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
	gw, err := gateway.New(cfg)
	if err != nil {
		return err
	}
	defer gw.Close()
	quiet, err := registry.Listen(os.Getenv(observe.Addr), slog.Default())
	if err != nil {
		return err
	}
	defer quiet()
	addr := os.Getenv("AGENT_RUNTIME_GATEWAY_ADDR")
	if addr == "" {
		addr = ":8081"
	}
	internal, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	defer internal.Close()
	listeners, servers := []net.Listener{internal}, []*http.Server{serving(gw)}
	var public net.Listener
	if addr := os.Getenv("AGENT_RUNTIME_GATEWAY_PUBLIC_ADDR"); addr != "" {
		if public, err = net.Listen("tcp", addr); err != nil {
			return err
		}
		defer public.Close()
		listeners, servers = append(listeners, public), append(servers, serving(gw.Public()))
	}
	listening(internal, public)
	// The gateway also carries what the workers publish, so it starts without the
	// keys. Until it has them it turns clients and devices away.
	go func() { _ = keys.Load(ctx) }()
	errc := make(chan error, len(servers))
	for i, server := range servers {
		go func() { errc <- server.Serve(listeners[i]) }()
	}
	select {
	case err := <-errc:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		drain, finish := context.WithTimeout(context.Background(), 30*time.Second)
		if err := gw.Drain(drain); err != nil {
			slog.Warn("the gateway leaves although not all connections have ended")
		}
		finish()
		// Cancel idle native task streams before HTTP waits for their handlers.
		closed := gw.Close()
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		for _, server := range servers {
			closed = errors.Join(closed, server.Shutdown(shutdown))
		}
		return closed
	}
}
