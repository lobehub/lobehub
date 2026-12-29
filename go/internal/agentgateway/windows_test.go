package agentgateway

import (
	"encoding/json"
	"fmt"
	"strconv"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// N74. The publisher never follows the lifetime of a viewer. A reconnect on
// either replica can replay the events produced after the last unsubscribe.
func TestWindowFanoutAndLastUnsubscribe(t *testing.T) {
	for _, replicated := range []bool{false, true} {
		for _, count := range []int{1, 2, 5} {
			t.Run(fmt.Sprintf("replicas=%t/windows=%d", replicated, count), func(t *testing.T) {
				var writer, ingress *testServer
				if replicated {
					cfg := replicaConfig(t)
					writer, ingress = replica(t, cfg), replica(t, cfg)
				} else {
					writer = newTestServer(t)
					ingress = writer
				}
				p := writer.publisher(t, writer.init)
				pages := make([]*websocket.Conn, count)
				sub := request{Type: "subscribe", OperationID: writer.init.OperationID}
				for i := range pages {
					node := ingress
					if i%2 != 0 {
						node = writer
					}
					page := node.dial(t, "owner")
					pages[i] = page
					write(t, page, sub)
					receiveKind(t, page, "resume_complete")
					// A presentation socket cannot claim or perform a tool.
					write(t, page, request{Type: "executor", OperationID: sub.OperationID})
					if msg := receiveKind(t, page, "error"); msg["code"] != "unsupported" {
						t.Fatal("observer became an executor", msg)
					}
				}
				assertResources := func(subscribers int) {
					t.Helper()
					first := writer.stats()
					total := first["subscriptions"]
					streams := first["active_publish_streams"]
					if ingress != writer {
						second := ingress.stats()
						total += second["subscriptions"]
						streams += second["active_publish_streams"]
					}
					if streams != 1 || total != uint64(subscribers) {
						t.Fatalf("%d windows, %d streams, %d subscriptions", subscribers, streams, total)
					}
				}
				for i, page := range pages {
					assertResources(count - i)
					id := strconv.Itoa(i + 1)
					publish(t, p, id, event("tool_start", id))
					for _, live := range pages[i:] {
						if got := receiveKind(t, live, "agent_event"); got["id"] != id {
							t.Fatal("window sequence mismatch", got)
						}
					}
					write(t, page, request{Type: "unsubscribe", OperationID: sub.OperationID})
					write(t, page, request{Type: "heartbeat"})
					receiveKind(t, page, "heartbeat_ack")
					page.CloseNow()
				}
				assertResources(0)
				publish(t, p, "offline", event("tool_end", "committed"))
				if err := p.End(t.Context(), "terminal", json.RawMessage(done)); err != nil {
					t.Fatal(err)
				}
				until := time.Now().Add(2 * time.Second)
				for writer.stats()["active_publish_streams"] != 0 && time.Now().Before(until) {
					time.Sleep(time.Millisecond)
				}
				if writer.stats()["active_publish_streams"] != 0 {
					t.Fatal("publisher still attached after terminal ack")
				}
				resumed := ingress.dial(t, "owner")
				sub.LastEventID = "1"
				write(t, resumed, sub)
				for i := 2; i <= count+2; i++ {
					if got := receiveKind(t, resumed, "agent_event"); got["id"] != strconv.Itoa(i) {
						t.Fatal("replay sequence mismatch", got)
					}
				}
				if msg := receiveKind(t, resumed, "session_complete"); msg["id"] != strconv.Itoa(count+3) {
					t.Fatal(msg)
				}
				if msg := receiveKind(t, resumed, "resume_complete"); msg["gap"] != false || msg["status"] != "completed" {
					t.Fatal(msg)
				}
			})
		}
	}
}

// A terminal lifecycle notification may cause the UI to stop listening.
// All operation frames must already be queued by the time it is sent.
func TestTerminalLifecycleFollowsVisibleCompletion(t *testing.T) {
	run := func(t *testing.T, writer, ingress *testServer) {
		page := ingress.dial(t, "owner")
		p := writer.publisher(t, writer.init)
		read(t, page, "op_lifecycle")
		write(t, page, request{Type: "subscribe", OperationID: writer.init.OperationID})
		read(t, page, "resume_complete")
		if err := p.End(t.Context(), "end", json.RawMessage(done)); err != nil {
			t.Fatal(err)
		}
		read(t, page, "agent_event")
		read(t, page, "session_complete")
		if ingress.cluster != nil {
			read(t, page, "resume_complete")
		}
		if msg := read(t, page, "op_lifecycle"); msg["status"] != "completed" {
			t.Fatal(msg)
		}
	}
	t.Run("local", func(t *testing.T) { s := newTestServer(t); run(t, s, s) })
	t.Run("replicated", func(t *testing.T) { cfg := replicaConfig(t); run(t, replica(t, cfg), replica(t, cfg)) })
}
