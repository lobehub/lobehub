package gateway

import (
	"reflect"
	"testing"
)

// Every window of the user hears of a run, with whose it is and which run it is
// part of. That lets nobody read it.
func TestTheNoticeOfARunReachesTheOwnerOnly(t *testing.T) {
	t.Run("standalone", func(t *testing.T) {
		s := newTestServer(t)
		testNotice(t, s, s)
	})
	t.Run("replica", func(t *testing.T) {
		cfg := replicaConfig(t)
		testNotice(t, replica(t, cfg), replica(t, cfg))
	})
}

func testNotice(t *testing.T, writer, reader *testServer) {
	t.Helper()
	init := Init{OperationID: "op_go_t2", Epoch: 1, StreamID: "new", UserID: "owner", AgentID: "agent", TopicID: "topic", ThreadID: "thread", GroupID: "group", ParentOperationID: "op_go_t1"}
	owner := reader.dial(t, "owner")
	workspace := reader.scopedSocket(t, "member", "workspace", init.OperationID)
	other := reader.dial(t, "other")
	bad := init
	bad.OperationID, bad.ThreadID = "op_go_bad", "a thread"
	if p, err := Open(t.Context(), writer.url, writer.cfg.ServiceToken, bad); err == nil {
		_ = p.Close()
		t.Fatal("accepted an ID with a space")
	}
	writer.publisher(t, init)
	got := read(t, owner, "op_lifecycle")
	want := map[string]any{"agentId": "agent", "groupId": "group", "parentOperationId": "op_go_t1", "threadId": "thread", "topicId": "topic"}
	if got["operationId"] != init.OperationID || got["status"] != "running" || !reflect.DeepEqual(got["meta"], want) {
		t.Fatal(got)
	}
	write(t, workspace, request{Type: "heartbeat"})
	read(t, workspace, "heartbeat_ack")
	write(t, other, request{Type: "heartbeat"})
	read(t, other, "heartbeat_ack")
	// A publisher that comes back says nothing new.
	writer.publisher(t, init)
	write(t, owner, request{Type: "heartbeat"})
	read(t, owner, "heartbeat_ack")
}
