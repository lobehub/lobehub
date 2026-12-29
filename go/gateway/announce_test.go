package gateway

import (
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/agent/testredis"
)

// The gateway that began a turn stopped before it told the others. The worker
// comes back, here to another one.
func TestAStartThatNobodyHeardOfIsToldLater(t *testing.T) {
	cfg := replicaConfig(t)
	stopped, next, reader := replica(t, cfg), replica(t, cfg), replica(t, cfg)
	testredis.Mute(stopped.cluster.db)
	page := reader.dial(t, "owner")
	write(t, page, request{Type: "heartbeat"})
	read(t, page, "heartbeat_ack")
	stopped.publisher(t, stopped.init)
	next.publisher(t, next.init)
	if got := read(t, page, "op_lifecycle"); got["operationId"] != "op1" || got["status"] != "running" {
		t.Fatal(got)
	}
	// Everybody knows it by now.
	next.publisher(t, next.init)
	write(t, page, request{Type: "heartbeat"})
	read(t, page, "heartbeat_ack")
}

// The devices use a connection of their own to wake the workers.
func TestEveryKindOfNotificationIsCounted(t *testing.T) {
	cfg := replicaConfig(t)
	cfg.CheckpointRedisURL, cfg.DeploymentID = cfg.Cluster.RedisURL, cfg.Cluster.DeploymentID
	cfg.HostURL, cfg.ReceiptToken = "http://127.0.0.1:1", strings.Repeat("r", 40)
	cfg.Cluster.PeerToken, cfg.Cluster.InstanceID = strings.Repeat("p", 40), "a"
	cfg.Cluster.Peers = map[string]string{"a": "http://127.0.0.1:1"}
	text := scrape(t, replica(t, cfg).cfg.Metrics)
	for _, kind := range []string{"run", "device", "turn"} {
		if !strings.Contains(text, `agent_runtime_notifications_failed_total{engine="go-v1",kind="`+kind+`"} 0`) {
			t.Error(kind)
		}
	}
}
