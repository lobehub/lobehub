// Command gateway runs the standalone Agent Gateway.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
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
	"github.com/lobehub/lobehub/go/gateway"
	"github.com/lobehub/lobehub/go/verify"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		log.Fatalf("gateway stopped: %v", err)
	}
}

// ticketKeys are what the tickets are checked with. The OIDC service signs them,
// or LobeHub Server in a deployment without it.
func ticketKeys() (*verify.Verifier, error) {
	service, token, published := os.Getenv("OIDC_SERVICE_URL"), os.Getenv("OIDC_SERVICE_TOKEN"), os.Getenv("LOOP_GATEWAY_JWKS_URL")
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	var fetch verify.Fetch
	switch {
	case (service == "") == (published == ""):
		return nil, errors.New("set either OIDC_SERVICE_URL, or LOOP_GATEWAY_JWKS_URL without the OIDC service")
	case service != "" && token == "":
		return nil, errors.New("OIDC_SERVICE_TOKEN is missing")
	case service != "":
		fetch = verify.InternalKeys(verify.Client(client, service, token))
	default:
		var err error
		if fetch, err = verify.PublishedKeys(client, published); err != nil {
			return nil, fmt.Errorf("LOOP_GATEWAY_JWKS_URL: %w", err)
		}
	}
	return verify.New(func(ctx context.Context) (jose.JSONWebKeySet, error) {
		set, err := fetch(ctx)
		if err != nil {
			log.Printf("The public keys of the gateway tickets could not be loaded: %v", err)
		}
		return set, err
	}), nil
}

func listen(addr string, handler http.Handler) *http.Server {
	return &http.Server{
		Addr: addr, Handler: handler, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second,
		MaxHeaderBytes: 32 << 10,
	}
}

func run(ctx context.Context) error {
	keys, err := ticketKeys()
	if err != nil {
		return err
	}
	cfg := gateway.Config{
		Keys:               keys,
		Mode:               os.Getenv("LOOP_GATEWAY_MODE"),
		ServiceToken:       os.Getenv("LOOP_GATEWAY_SERVICE_TOKEN"),
		AdminToken:         os.Getenv("LOOP_GATEWAY_ADMIN_TOKEN"),
		CheckpointRedisURL: os.Getenv("LOOP_CHECKPOINT_REDIS_URL"), DeploymentID: os.Getenv("LOOP_DEPLOYMENT_ID"),
		ReceiptToken: os.Getenv("LOOP_DEVICE_RECEIPT_TOKEN"),
		GrantToken:   os.Getenv("LOOP_DEVICE_GRANT_TOKEN"),
		HostURL:      os.Getenv("LOOP_HOST_URL"),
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
	addr := os.Getenv("LOOP_GATEWAY_ADDR")
	if addr == "" {
		addr = ":8081"
	}
	// The gateway also carries what the workers publish, so it starts without the
	// keys. Until it has them it turns clients and devices away.
	go func() { _ = keys.Load(ctx) }()
	servers := []*http.Server{listen(addr, gw)}
	log.Printf("Standalone gateway on %s, for LobeHub's services", addr)
	if public := os.Getenv("LOOP_GATEWAY_PUBLIC_ADDR"); public != "" {
		servers = append(servers, listen(public, gw.Public()))
		log.Printf("Clients and devices connect on %s", public)
	}
	errc := make(chan error, len(servers))
	for _, server := range servers {
		go func() { errc <- server.ListenAndServe() }()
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
			log.Print("Gateway drain deadline reached")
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
