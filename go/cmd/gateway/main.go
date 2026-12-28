// Command gateway runs the standalone Agent Gateway.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/lobehub/lobehub/go/agent/bridge"
	"github.com/lobehub/lobehub/go/agent/edge"
	"github.com/lobehub/lobehub/go/gateway"
	"github.com/lobehub/lobehub/go/observe"
)

func main() {
	about := observe.Info{
		Service: "gateway", Deployment: os.Getenv("LOOP_DEPLOYMENT_ID"), Release: os.Getenv("LOOP_RELEASE"), Version: os.Getenv("LOOP_LOBEHUB_VERSION"),
	}
	slog.SetDefault(observe.NewLogger(os.Stderr, about))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, observe.NewRegistry(about)); err != nil {
		slog.Error("gateway stopped", "error", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, registry *observe.Registry) error {
	cfg := gateway.Config{
		Mode:               os.Getenv("LOOP_GATEWAY_MODE"),
		ServiceToken:       os.Getenv("LOOP_GATEWAY_SERVICE_TOKEN"),
		JWTSecret:          os.Getenv("LOOP_GATEWAY_JWT_SECRET"),
		AdminToken:         os.Getenv("LOOP_GATEWAY_ADMIN_TOKEN"),
		CheckpointRedisURL: os.Getenv("LOOP_CHECKPOINT_REDIS_URL"), DeploymentID: os.Getenv("LOOP_DEPLOYMENT_ID"),
		ReceiptToken: os.Getenv("LOOP_DEVICE_RECEIPT_TOKEN"),
		GrantToken:   os.Getenv("LOOP_DEVICE_GRANT_TOKEN"),
		HostURL:      os.Getenv("LOOP_HOST_URL"),
		Metrics:      registry,
	}
	for name, target := range map[string]*uint64{"LOOP_AGENT_ROUTE_VERSION": &cfg.AgentRouteVersion, "LOOP_DEVICE_ROUTE_VERSION": &cfg.DeviceRouteVersion} {
		if raw := os.Getenv(name); raw != "" {
			n, err := strconv.ParseUint(raw, 10, 53)
			if err != nil || n == 0 {
				return errors.New("invalid " + name)
			}
			*target = n
		}
	}
	for name, target := range map[string]*int{"LOOP_GATEWAY_MAX_WINDOWS": &cfg.MaxWindows, "LOOP_GATEWAY_MAX_PUBLISHERS": &cfg.MaxPublishers} {
		if raw := os.Getenv(name); raw != "" {
			n, err := strconv.Atoi(raw)
			if err != nil || n < 1 {
				return errors.New("invalid " + name)
			}
			*target = n
		}
	}
	if origins := os.Getenv("LOOP_GATEWAY_ALLOWED_ORIGINS"); origins != "" {
		cfg.AllowedOrigins = strings.Split(origins, ",")
	}
	redisURL, peers := os.Getenv("LOOP_GATEWAY_REDIS_URL"), os.Getenv("LOOP_GATEWAY_PEERS")
	instanceID, peerToken := os.Getenv("LOOP_GATEWAY_INSTANCE_ID"), os.Getenv("LOOP_GATEWAY_PEER_TOKEN")
	if redisURL != "" || peers != "" || instanceID != "" || peerToken != "" {
		cfg.Cluster = &gateway.ClusterConfig{RedisURL: redisURL, DeploymentID: os.Getenv("LOOP_DEPLOYMENT_ID"), InstanceID: instanceID, PeerToken: peerToken}
		if peers != "" && json.Unmarshal([]byte(peers), &cfg.Cluster.Peers) != nil {
			return errors.New("LOOP_GATEWAY_PEERS must map instance IDs to internal origins")
		}
	}
	mark, err := edge.Secret(os.Getenv(edge.Env))
	if err != nil {
		return err
	}
	for role, target := range map[string]**bridge.Config{"agent": &cfg.AgentBridge, "device": &cfg.DeviceBridge} {
		prefix := "LOOP_" + strings.ToUpper(role) + "_BRIDGE_"
		url, token, version := os.Getenv(prefix+"URL"), os.Getenv(prefix+"TOKEN"), os.Getenv(prefix+"VERSION")
		if url == "" && token == "" && version == "" {
			continue
		}
		if version == "" {
			version = "1"
		}
		n, err := strconv.ParseUint(version, 10, 53)
		if err != nil {
			return errors.New("invalid bridge route version")
		}
		*target = &bridge.Config{Role: role, URL: url, Token: token, Version: n, RequestSecret: mark}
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
	addr := os.Getenv("LOOP_GATEWAY_ADDR")
	if addr == "" {
		addr = ":8081"
	}
	server := &http.Server{
		Addr: addr, Handler: gw, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second,
		MaxHeaderBytes: 32 << 10,
	}
	errc := make(chan error, 1)
	go func() { errc <- server.ListenAndServe() }()
	slog.Info("starting gateway", "addr", addr)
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
		return errors.Join(closed, server.Shutdown(shutdown))
	}
}
