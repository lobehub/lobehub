package gateway

import (
	"fmt"
	"io"

	"github.com/lobehub/lobehub/go/agent/bridge"
)

// Only the two deployment roles are labels. Operation, target and identity
// are never metric dimensions. Keep the original aggregate series for DC.
var bridgeMetrics = []struct {
	key     string
	counter bool
	read    func(bridge.Budget) uint64
}{
	{"streams", false, func(b bridge.Budget) uint64 { return b.Streams }},
	{"connections", false, func(b bridge.Budget) uint64 { return b.Connections }},
	{"idle", false, func(b bridge.Budget) uint64 { return b.Idle }},
	{"pending", false, func(b bridge.Budget) uint64 { return b.Pending }},
	{"bytes", false, func(b bridge.Budget) uint64 { return b.Bytes }},
	{"frame_capacity_bytes", false, func(b bridge.Budget) uint64 { return b.FrameCapacity }},
	{"window_capacity_bytes", false, func(b bridge.Budget) uint64 { return b.WindowCapacity }},
	{"handshakes", true, func(b bridge.Budget) uint64 { return b.Handshakes }},
	{"reconnects", true, func(b bridge.Budget) uint64 { return b.Reconnects }},
	{"rejected", true, func(b bridge.Budget) uint64 { return b.Rejected }},
	{"sent_bytes", true, func(b bridge.Budget) uint64 { return b.Written }},
	{"dials", true, func(b bridge.Budget) uint64 { return b.Dials }},
	{"sent_frames", true, func(b bridge.Budget) uint64 { return b.Sent }},
	{"received_frames", true, func(b bridge.Budget) uint64 { return b.Received }},
	{"received_bytes", true, func(b bridge.Budget) uint64 { return b.ReadBytes }},
	{"declined", true, func(b bridge.Budget) uint64 { return b.Declined }},
	{"acknowledged", true, func(b bridge.Budget) uint64 { return b.Acknowledged }},
	{"idle_closes", true, func(b bridge.Budget) uint64 { return b.IdleCloses }},
	{"idle_milliseconds", true, func(b bridge.Budget) uint64 { return b.IdleMillis }},
}

func (s *Server) bridgeStats(values map[string]uint64) {
	for role, p := range map[string]*bridge.Pool{"agent": s.agentPeer, "device": s.devicePeer} {
		if p == nil {
			continue
		}
		peers, frames := p.Stats()
		values["bridges"] += peers
		values["forwarded"] += frames
		b := p.Budget()
		for _, metric := range bridgeMetrics {
			n := metric.read(b)
			values["bridge_"+metric.key] += n
			values["bridge_"+role+"_"+metric.key] = n
		}
	}
}

func writeBridgeMetrics(w io.Writer, values map[string]uint64) {
	for _, metric := range bridgeMetrics {
		suffix, kind := "", "gauge"
		if metric.counter {
			suffix, kind = "_total", "counter"
		}
		key := metric.key + suffix
		fmt.Fprintf(w, "# TYPE agent_runtime_gateway_bridge_%s %s\nagent_runtime_gateway_bridge_%s %d\n", key, kind, key, values["bridge_"+metric.key])
		fmt.Fprintf(w, "# TYPE agent_runtime_gateway_peer_%s %s\n", key, kind)
		for _, role := range []string{"agent", "device"} {
			if n, enabled := values["bridge_"+role+"_"+metric.key]; enabled {
				fmt.Fprintf(w, "agent_runtime_gateway_peer_%s{role=%q} %d\n", key, role, n)
			}
		}
	}
}
