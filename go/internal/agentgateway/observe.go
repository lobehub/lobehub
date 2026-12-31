package agentgateway

import (
	"context"
	"log/slog"
	"strings"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/lobehub/lobehub/go/internal/observe"
)

// broadcast writes the lines about one connection of a worker: a run is shown
// here from now on, and what became of it. They hold no event.
type broadcast struct {
	// authority says who orders the events, this gateway or the edge.
	authority string
	began     time.Time
	init      Init
	events    int
	// calls is how many batches they went to the edge in.
	calls int
	ended bool
	code  string
	// err is what the edge or the way to it said, together how many events it
	// refused at once.
	err      error
	together int
}

func (b *broadcast) open(init Init) {
	b.init, b.began = init, time.Now()
	slog.Info("a worker publishes a run", observe.OperationID, init.OperationID, "epoch", init.Epoch, "authority", b.authority)
}

// heard follows every frame. Code is why it was refused, or empty.
func (b *broadcast) heard(f frame, code string, err error) {
	switch {
	case code != "":
		b.code, b.err = code, err
		if b.began.IsZero() && f.Init != nil && validID(f.Init.OperationID) {
			slog.Warn("a worker may not publish a run", observe.OperationID, f.Init.OperationID, "epoch", f.Init.Epoch, "authority", b.authority, "code", code)
		}
	case f.Type == "end":
		b.events, b.ended = b.events+1, true
	case f.Type == "publish":
		b.events++
	}
}

func (b *broadcast) over() {
	if b.began.IsZero() {
		return
	}
	line := []any{
		observe.OperationID, b.init.OperationID, "epoch", b.init.Epoch, "authority", b.authority,
		"events", b.events, "ended", b.ended, "ms", time.Since(b.began).Milliseconds(),
	}
	if b.authority == "edge" {
		line = append(line, "calls", b.calls)
	}
	if b.code != "" {
		line = append(line, "code", b.code)
		if b.together > 0 {
			line = append(line, "together", b.together)
		}
		if b.err != nil {
			line = append(line, "error", b.err)
		}
		slog.Warn("a frame of a run was refused", line...)
		return
	}
	slog.Info("a worker stopped publishing a run", line...)
}

// series are the numbers of adminStats as metrics. Those that end in _total
// only grow.
var series = []string{
	"users", "connections", "subscriptions", "running", "retained", "publishers", "devices", "terminals", "dispatches_total", "receipts_total",
	"device_redis_connections", "device_redis_idle_connections", "bridges", "forwarded_total", "tail_reads_total", "tail_repairs_total",
	"dropped_notices_total", "rejected_total", "slow_windows_total", "device_pending", "draining", "active_publish_streams", "active_rpc",
}

var seriesHelp = map[string]string{
	"connections":        "Windows of browsers that are connected here.",
	"subscriptions":      "Runs that those windows follow, added up.",
	"publishers":         "Workers' connections, one for each run that is shown.",
	"running":            "Runs that go on. With several replicas each of them reports all, so take the maximum.",
	"retained":           "Runs whose events can be read again. With several replicas each of them reports all, so take the maximum.",
	"devices":            "Devices that are connected here.",
	"device_pending":     "Calls that devices have not answered yet.",
	"dispatches_total":   "Calls that were sent to devices.",
	"receipts_total":     "Results of devices that LobeHub took.",
	"rejected_total":     "Connections and requests that were refused because this gateway is full or leaves.",
	"slow_windows_total": "Windows that were disconnected because they did not keep up.",
	"draining":           "1 while this process leaves.",
	"redis_up":           "Whether the shared store of the replicas answers. Only with several replicas.",
}

// numbers gives them to a registry. Which there are depends on what this
// gateway does, so Describe says nothing.
type numbers struct{ s *Server }

func (numbers) Describe(chan<- *prometheus.Desc) {}

func (n numbers) Collect(out chan<- prometheus.Metric) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	values, err := n.s.adminStats(ctx)
	shared := n.s.cluster != nil && n.s.agentPeer == nil
	if err != nil {
		// The connections of this process are still worth knowing.
		values = n.s.stats()
		delete(values, "running")
		delete(values, "retained")
	}
	give := func(name, help string, value float64, labels []string, held ...string) {
		kind := prometheus.GaugeValue
		if strings.HasSuffix(name, "_total") {
			kind = prometheus.CounterValue
		}
		out <- prometheus.MustNewConstMetric(prometheus.NewDesc("agent_runtime_gateway_"+name, help, labels, nil), kind, value, held...)
	}
	if shared {
		up := 1.0
		if err != nil {
			up = 0
		}
		give("redis_up", seriesHelp["redis_up"], up, nil)
	}
	for _, name := range series {
		key := strings.TrimSuffix(name, "_total")
		if value, ok := values[key]; ok || err == nil {
			give(name, seriesHelp[name], float64(value), nil)
		}
	}
	for _, role := range []string{"agent", "device"} {
		if up, enabled := values["bridge_"+role+"_up"]; enabled {
			give("peer_up", bridgeUpHelp, float64(up), []string{"role"}, role)
		}
	}
	for _, metric := range bridgeMetrics {
		name := metric.key
		if metric.counter {
			name += "_total"
		}
		give("bridge_"+name, metric.help, float64(values["bridge_"+metric.key]), nil)
		for _, role := range []string{"agent", "device"} {
			if value, enabled := values["bridge_"+role+"_"+metric.key]; enabled {
				give("peer_"+name, metric.help, float64(value), []string{"role"}, role)
			}
		}
	}
}
