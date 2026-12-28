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
	help    string
}{
	{"streams", false, func(b bridge.Budget) uint64 { return b.Streams }, "Runs or devices that use a bridge now."},
	{"connections", false, func(b bridge.Budget) uint64 { return b.Connections }, "Open connections. They open when needed and close when idle, so none is no outage."},
	{"idle", false, func(b bridge.Budget) uint64 { return b.Idle }, "Connections that nobody uses and that close soon."},
	{"pending", false, func(b bridge.Budget) uint64 { return b.Pending }, "Frames that wait for an acknowledgement."},
	{"bytes", false, func(b bridge.Budget) uint64 { return b.Bytes }, "Their size."},
	{"frame_capacity_bytes", false, func(b bridge.Budget) uint64 { return b.FrameCapacity }, "Largest frame of the open connections, added up."},
	{"window_capacity_bytes", false, func(b bridge.Budget) uint64 { return b.WindowCapacity }, "How much may wait for an acknowledgement on the open connections, added up."},
	{"handshakes", true, func(b bridge.Budget) uint64 { return b.Handshakes }, "Connections that opened."},
	{"reconnects", true, func(b bridge.Budget) uint64 { return b.Reconnects }, "Requests that were sent again after a connection was lost or did not open."},
	{"rejected", true, func(b bridge.Budget) uint64 { return b.Rejected }, "Requests that were not sent because too much waits already."},
	{"sent_bytes", true, func(b bridge.Budget) uint64 { return b.Written }, ""},
	{"dials_failed", true, func(b bridge.Budget) uint64 { return b.Failed }, "Attempts that failed. The log says why."},
	{"broken", true, func(b bridge.Budget) uint64 { return b.Broken }, "Connections that were lost while something used them."},
	{"dials", true, func(b bridge.Budget) uint64 { return b.Dials }, "Attempts to connect."},
	{"sent_frames", true, func(b bridge.Budget) uint64 { return b.Sent }, ""},
	{"received_frames", true, func(b bridge.Budget) uint64 { return b.Received }, ""},
	{"received_bytes", true, func(b bridge.Budget) uint64 { return b.ReadBytes }, ""},
	{"declined", true, func(b bridge.Budget) uint64 { return b.Declined }, "Requests that the other side refused or does not know."},
	{"acknowledged", true, func(b bridge.Budget) uint64 { return b.Acknowledged }, "Requests that the other side took."},
	{"idle_closes", true, func(b bridge.Budget) uint64 { return b.IdleCloses }, ""},
	{"idle_milliseconds", true, func(b bridge.Budget) uint64 { return b.IdleMillis }, ""},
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
		values["bridge_"+role+"_up"] = 0
		if b.Up {
			values["bridge_"+role+"_up"] = 1
		}
	}
}

const bridgeUpHelp = "Whether the last connection opened, or none was tried yet."

func writeBridgeMetrics(w io.Writer, values map[string]uint64) {
	fmt.Fprintln(w, "# TYPE loop_gateway_peer_up gauge")
	for _, role := range []string{"agent", "device"} {
		if up, enabled := values["bridge_"+role+"_up"]; enabled {
			fmt.Fprintf(w, "loop_gateway_peer_up{role=%q} %d\n", role, up)
		}
	}
	for _, metric := range bridgeMetrics {
		suffix, kind := "", "gauge"
		if metric.counter {
			suffix, kind = "_total", "counter"
		}
		key := metric.key + suffix
		fmt.Fprintf(w, "# TYPE loop_gateway_bridge_%s %s\nloop_gateway_bridge_%s %d\n", key, kind, key, values["bridge_"+metric.key])
		fmt.Fprintf(w, "# TYPE loop_gateway_peer_%s %s\n", key, kind)
		for _, role := range []string{"agent", "device"} {
			if n, enabled := values["bridge_"+role+"_"+metric.key]; enabled {
				fmt.Fprintf(w, "loop_gateway_peer_%s{role=%q} %d\n", key, role, n)
			}
		}
	}
}
