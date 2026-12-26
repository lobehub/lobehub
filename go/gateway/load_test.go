package gateway

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http/httptest"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/golang-jwt/jwt/v5"

	"github.com/lobehub/lobehub/go/agent/testredis"
)

// loadStreams is how many turns publish at once.
const loadStreams = 4

// publish opens the streams of new turns and sends the first part of each. The
// result ends them.
func (h *loadHarness) publish(t *testing.T) (end func()) {
	t.Helper()
	var open []*Publisher
	for range loadStreams {
		id := "op_go_" + rand.Text()
		p, err := Open(t.Context(), h.listeners[0][0]+"/", h.gw.cfg.ServiceToken, "", Init{OperationID: id, StreamID: rand.Text(), Epoch: 1, UserID: "active", TopicID: id})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = p.Close() })
		for i := range 25 {
			publish(t, p, strconv.Itoa(i), event("stream_chunk", "x"))
		}
		open = append(open, p)
	}
	return func() {
		t.Helper()
		for _, p := range open {
			if err := p.End(t.Context(), "end", json.RawMessage(done)); err != nil {
				t.Fatal(err)
			}
			_ = p.Close()
		}
	}
}

func parallelLoad(t *testing.T, from, to int, f func(int) error) {
	t.Helper()
	var wg sync.WaitGroup
	failures := make(chan error, 1)
	for lane := range 48 {
		wg.Go(func() {
			for i := from + lane; i < to; i += 48 {
				if len(failures) != 0 {
					return
				}
				if err := f(i); err != nil {
					select {
					case failures <- fmt.Errorf("client %d: %w", i, err):
					default:
					}
					return
				}
			}
		})
	}
	wg.Wait()
	select {
	case err := <-failures:
		t.Fatal(err)
	default:
	}
}

func clientPair(ctx context.Context, cfg Config, windowURL, deviceURL string, n int) ([2]*websocket.Conn, error) {
	var pair [2]*websocket.Conn
	id := "idle-" + strconv.Itoa(n)
	for role, base := range []string{windowURL, deviceURL} {
		claims := validClaims(id)
		var data jwt.Claims = claims
		if role == 1 {
			claims.Audience = jwt.ClaimStrings{ticketIssuer + ":device"}
			data = struct {
				jwt.RegisteredClaims
				Device string `json:"deviceId"`
			}{claims, "test"}
		}
		token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, data).SignedString([]byte(cfg.JWTSecret))
		if err != nil {
			return pair, err
		}
		path := browserPath + "?clientId=test&token=" + token
		expected := "ready"
		if role == 1 {
			path = "/ws?engine=go-v1&userId=" + id + "&deviceId=test"
			expected = "auth_success"
		}
		ws, _, err := websocket.Dial(ctx, base+path, nil)
		if err != nil {
			var failure *net.OpError
			if errors.As(err, &failure) {
				return pair, failure
			}
			return pair, errors.New("load socket handshake failed")
		}
		pair[role] = ws
		if role == 1 {
			if err := wsjson.Write(ctx, ws, map[string]string{"type": "auth", "tokenType": "jwt", "token": token}); err != nil {
				return pair, err
			}
		}
		var reason struct{ Type string }
		if err := wsjson.Read(ctx, ws, &reason); err != nil || reason.Type != expected {
			return pair, errors.New("load client authentication failed")
		}
	}
	return pair, nil
}

// Each mode is opt-in. Thousands of loopback sockets require an isolated
// Linux network namespace even when the driver runs on another OS.
func loadCount(t *testing.T, mode string) int {
	t.Helper()
	selected := os.Getenv("LOOP_GATEWAY_LOAD_MODE")
	if selected == "" {
		selected = "idle"
	}
	if selected != mode || os.Getenv("LOOP_GATEWAY_LOAD") == "" {
		t.Skipf("run gateway/load.sh %s", mode)
	}
	if runtime.GOOS != "linux" || os.Getenv("LOOP_LOAD_ISOLATED") != "1" {
		t.Fatal("use gateway/load.sh in an isolated Linux container")
	}
	interfaces, err := net.Interfaces()
	if err != nil {
		t.Fatal(err)
	}
	for _, i := range interfaces {
		if i.Flags&net.FlagUp != 0 && i.Flags&net.FlagLoopback == 0 {
			t.Fatal("load test requires a network namespace with only loopback enabled")
		}
	}
	count, err := strconv.Atoi(os.Getenv("LOOP_GATEWAY_LOAD"))
	if err != nil || count < 1 || count > 10000 {
		t.Fatal("LOOP_GATEWAY_LOAD must be between 1 and 10000")
	}
	return count
}

type loadHarness struct {
	gw        *Server
	clients   [][2]*websocket.Conn
	listeners [][2]string
}

func newLoadHarness(t *testing.T, count, listeners int) *loadHarness {
	t.Helper()
	cfg := Config{ServiceToken: rand.Text() + rand.Text(), JWTSecret: rand.Text() + rand.Text(), CheckpointRedisURL: testredis.URL(t), DeploymentID: rand.Text(), ReceiptToken: rand.Text() + rand.Text(), HostURL: "http://127.0.0.1:1"}
	gw, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	h := &loadHarness{gw: gw, clients: make([][2]*websocket.Conn, count)}
	for range listeners {
		windows, devices := httptest.NewServer(gw), httptest.NewServer(gw)
		t.Cleanup(windows.Close)
		t.Cleanup(devices.Close)
		h.listeners = append(h.listeners, [2]string{windows.URL, devices.URL})
	}
	t.Cleanup(func() {
		if err := gw.Close(); err != nil {
			t.Error(err)
		}
	})
	t.Cleanup(func() { h.disconnect(t) })
	return h
}

func closeLoadPair(pair [2]*websocket.Conn) {
	for _, ws := range pair {
		if ws != nil {
			_ = ws.CloseNow()
		}
	}
}

func (h *loadHarness) disconnect(t *testing.T) {
	parallelLoad(t, 0, len(h.clients), func(i int) error {
		closeLoadPair(h.clients[i])
		h.clients[i] = [2]*websocket.Conn{}
		return nil
	})
}

func (h *loadHarness) connect(t *testing.T, from, to, round int, subscribe bool) {
	t.Helper()
	endpoint := h.listeners[round%len(h.listeners)]
	parallelLoad(t, from, to, func(i int) error {
		ctx, stop := context.WithTimeout(t.Context(), 30*time.Second)
		defer stop()
		// Alternate abrupt disconnect and takeover before closing the prior
		// pair. Keep the prior pair reachable by cleanup if the dial fails.
		old := h.clients[i]
		if (i+round)%2 == 0 {
			closeLoadPair(old)
			old = [2]*websocket.Conn{}
			h.clients[i] = old
		}
		pair, err := clientPair(ctx, h.gw.cfg, endpoint[0], endpoint[1], i)
		if err != nil {
			closeLoadPair(pair)
			return err
		}
		h.clients[i] = pair
		closeLoadPair(old)
		if !subscribe {
			return nil
		}
		req := request{Type: "subscribe", OperationID: fmt.Sprintf("op_go_idle_%d", i)}
		if err := wsjson.Write(ctx, pair[0], req); err != nil {
			return err
		}
		var reply struct {
			Type        string
			OperationID string
			Pending     bool
		}
		if err := wsjson.Read(ctx, pair[0], &reply); err != nil || reply.Type != "resume_complete" || !reply.Pending || reply.OperationID != req.OperationID {
			return errors.New("idle subscription not restored")
		}
		return nil
	})
}

func (h *loadHarness) heartbeat(t *testing.T, from, to int) {
	t.Helper()
	parallelLoad(t, from, to, func(i int) error {
		ctx, stop := context.WithTimeout(t.Context(), 15*time.Second)
		defer stop()
		for _, ws := range h.clients[i] {
			if err := ws.Write(ctx, websocket.MessageText, []byte(`{"type":"heartbeat"}`)); err != nil {
				return err
			}
			var ack struct{ Type string }
			if err := wsjson.Read(ctx, ws, &ack); err != nil || ack.Type != "heartbeat_ack" {
				return errors.New("heartbeat failed")
			}
		}
		return nil
	})
}

func TestGatewayIdleScale(t *testing.T) {
	maxCount := loadCount(t, "idle")
	t.Run("bridge", profileGatewayTransport)
	cycle := 30 * time.Second
	if raw := os.Getenv("LOOP_GATEWAY_LOAD_CYCLE"); raw != "" {
		var err error
		cycle, err = time.ParseDuration(raw)
		if err != nil || cycle <= 0 || cycle > 35*time.Second {
			t.Fatal("invalid heartbeat interval")
		}
	}
	h := newLoadHarness(t, maxCount, 1)
	prior := 0
	levels := []int{0}
	if maxCount > 1000 {
		levels = append(levels, 1000)
	}
	levels = append(levels, maxCount)
	for _, count := range levels {
		began := time.Now()
		h.connect(t, prior, count, 0, false)
		prior = count
		t.Logf("connected %d pairs in %s", count, time.Since(began).Round(time.Millisecond))
		heartbeat := func() {
			if count == 0 {
				return
			}
			select {
			case <-t.Context().Done():
				t.Fatal(t.Context().Err())
			case <-time.After(cycle):
			}
			h.heartbeat(t, 0, count)
		}
		for range 2 {
			heartbeat()
		}
		idle := h.gatewayLoadUsage(t)
		end := h.publish(t)
		heartbeat()
		if n := h.gw.stats()["active_publish_streams"]; n != loadStreams {
			t.Fatal("wrong number of active streams", n)
		}
		busy := h.gatewayLoadUsage(t)
		end()
		deadline := time.Now().Add(5 * time.Second)
		for h.gw.stats()["active_publish_streams"] != 0 && time.Now().Before(deadline) {
			time.Sleep(10 * time.Millisecond)
		}
		released, stats := h.gatewayLoadUsage(t), h.gw.stats()
		if stats["connections"] != uint64(count) || stats["devices"] != uint64(count) {
			t.Fatal(stats)
		}
		for _, key := range strings.Fields("subscriptions device_pending active_publish_streams active_rpc bridges publishers") {
			if stats[key] != 0 {
				t.Fatalf("leaked %s: %d", key, stats[key])
			}
		}
		if released.FD-released.RedisFD > idle.FD-idle.RedisFD+2 || released.Goroutines > idle.Goroutines+4 {
			t.Fatal("finished streams left resources behind", idle, released)
		}
		raw, _ := json.Marshal(map[string]any{"windows": count, "devices": count, "heartbeat": cycle.String(), "idle": idle, "active": busy, "released": released, "gateway": stats})
		t.Log(string(raw))
	}
}
