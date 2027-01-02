package agentgateway

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"testing"
	"time"
)

// The gateway and socket drivers share a process. Compare its resources to cold
// after all clients leave.
type loadUsage struct {
	FD         int    `json:"fd"`
	RedisFD    int    `json:"redis_connections"`
	Goroutines int    `json:"goroutines"`
	HeapBytes  uint64 `json:"heap_bytes"`
}

func (h *loadHarness) gatewayLoadUsage(t *testing.T) loadUsage {
	t.Helper()
	runtime.GC()
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	fds, err := os.ReadDir("/proc/self/fd")
	if err != nil {
		t.Fatal(err)
	}
	total, idle := h.gw.devices.RedisConnections()
	if total < 1 || total > 36 || idle > 4 || idle > total {
		t.Fatal("Gateway Redis pool outside configured bounds", total, idle)
	}
	return loadUsage{len(fds) - 1, int(total), runtime.NumGoroutine(), mem.HeapAlloc}
}

// A takeover may be acknowledged before the former socket's reader exits.
// Wait for actual detachment, including any residual auth or write loops.
func (h *loadHarness) waitPopulation(t *testing.T, windows, devices, active int) map[string]uint64 {
	t.Helper()
	deadline := time.Now().Add(12 * time.Second)
	for {
		stats := h.gw.stats()
		stats["window_slots"] = uint64(h.gw.gate.windows.Load())
		if stats["window_slots"] == uint64(windows) && stats["connections"] == uint64(windows) &&
			stats["subscriptions"] == uint64(windows) && stats["users"] == uint64(windows) &&
			stats["devices"] == uint64(devices) && stats["active_publish_streams"] == uint64(active) &&
			stats["publishers"] == uint64(active) && stats["running"] == uint64(active) &&
			stats["device_pending"] == 0 && stats["active_rpc"] == 0 && stats["bridges"] == 0 &&
			stats["slow_windows"] == 0 && stats["rejected"] == 0 {
			return stats
		}
		if time.Now().After(deadline) {
			t.Fatalf("expected %d subscribed windows, %d devices and %d publishers: %v", windows, devices, active, stats)
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func TestGatewayReconnectScale(t *testing.T) {
	count := loadCount(t, "reconnect")
	// Rotate the loopback listener pair on each full reconnect to avoid
	// reusing the same TCP four-tuples while old ones are still in TIME_WAIT.
	h := newLoadHarness(t, count, 4)
	begin := time.Now()
	driver := h.gatewayLoadUsage(t)
	check := func(phase string, windows, devices, active int) {
		t.Helper()
		stats := h.waitPopulation(t, windows, devices, active)
		raw, err := json.Marshal(map[string]any{
			"phase": phase, "elapsed_ms": time.Since(begin).Milliseconds(), "gateway": stats, "gateway_and_clients": h.gatewayLoadUsage(t),
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Log(string(raw))
	}

	check("cold", 0, 0, 0)
	h.connect(t, 0, count, 0, true)
	h.heartbeat(t, 0, count)
	check("connected", count, count, 0)
	for round := 1; round <= 3; round++ {
		end := h.publish(t)
		h.connect(t, 0, count, round, true)
		h.heartbeat(t, 0, count)
		check(fmt.Sprintf("active-%d", round), count, count, loadStreams)
		end()
		check(fmt.Sprintf("released-%d", round), count, count, 0)
	}

	// Stop both reads and writes without a TCP close. Keep the remaining
	// clients alive. Sample before and after each lease boundary, never
	// exactly at expiration, and allow time for the socket readers to exit.
	h.heartbeat(t, 0, count)
	silent := max(1, count/10)
	live := count - silent
	start := time.Now()
	for _, p := range []struct {
		seconds          int
		windows, devices int
	}{
		{25, count, count}, {50, count, count}, {75, count, count}, {100, count, count},
		{130, count, live}, {155, count, live}, {190, live, live},
	} {
		select {
		case <-t.Context().Done():
			t.Fatal(t.Context().Err())
		case <-time.After(time.Until(start.Add(time.Duration(p.seconds) * time.Second))):
		}
		h.heartbeat(t, silent, count)
		check(fmt.Sprintf("silent-%ds", p.seconds), p.windows, p.devices, 0)
	}

	// Confirm expiry on the wire before reconnecting. Closing locally or
	// replacing the device first would mask a stale server-side socket.
	parallelLoad(t, 0, silent, func(i int) error {
		ctx, stop := context.WithTimeout(t.Context(), 3*time.Second)
		defer stop()
		for role, ws := range h.clients[i] {
			if _, _, err := ws.Read(ctx); err == nil || ctx.Err() != nil {
				return fmt.Errorf("role %d did not close on heartbeat expiry", role)
			}
		}
		return nil
	})
	h.connect(t, 0, silent, 4, true)
	h.heartbeat(t, 0, count)
	check("rejoined", count, count, 0)
	h.disconnect(t)
	check("disconnected", 0, 0, 0)
	deadline := time.Now().Add(15 * time.Second)
	for {
		end := h.gatewayLoadUsage(t)
		if end.FD-end.RedisFD <= driver.FD-driver.RedisFD+2 && end.Goroutines <= driver.Goroutines+4 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("retained socket resources: cold=%+v final=%+v", driver, end)
		}
		time.Sleep(250 * time.Millisecond)
	}
	check("settled", 0, 0, 0)
}
