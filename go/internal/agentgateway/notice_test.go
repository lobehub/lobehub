package agentgateway

import (
	"encoding/json"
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
	init := Init{OperationID: "op_1798459200000_agt_a_tpc_t2_go_0123456789abcdef", Epoch: 1, StreamID: "new", UserID: "owner", AgentID: "agent", TopicID: "topic", ThreadID: "thread", GroupID: "group", ParentOperationID: "op_1798459200000_agt_a_tpc_t1_go_0123456789abcdef"}
	owner := reader.dial(t, "owner")
	workspace := reader.scopedSocket(t, "member", "workspace", init.OperationID)
	other := reader.dial(t, "other")
	bad := init
	bad.OperationID, bad.ThreadID = "op_1798459200000_agt_a_tpc_bad_go_0123456789abcdef", "a thread"
	if p, err := Open(t.Context(), writer.url, writer.cfg.ServiceToken, "", nil, bad); err == nil {
		_ = p.Close()
		t.Fatal("accepted an ID with a space")
	}
	writer.publisher(t, init)
	got := read(t, owner, "op_lifecycle")
	want := map[string]any{"agentId": "agent", "groupId": "group", "parentOperationId": "op_1798459200000_agt_a_tpc_t1_go_0123456789abcdef", "threadId": "thread", "topicId": "topic"}
	if got["operationId"] != init.OperationID || got["status"] != "running" || !reflect.DeepEqual(got["meta"], want) {
		t.Fatal(got)
	}
	write(t, workspace, request{Type: "heartbeat"})
	read(t, workspace, "heartbeat_ack")
	write(t, other, request{Type: "heartbeat"})
	read(t, other, "heartbeat_ack")
	// A publisher that comes back says nothing new.
	p := writer.publisher(t, init)
	write(t, owner, request{Type: "heartbeat"})
	read(t, owner, "heartbeat_ack")
	// The end of the run reaches a window that never subscribed to it, too.
	if err := p.End(t.Context(), "end", json.RawMessage(`{"type":"agent_runtime_end","data":{"reason":"done"}}`)); err != nil {
		t.Fatal(err)
	}
	got = read(t, owner, "op_lifecycle")
	if got["operationId"] != init.OperationID || got["status"] != "completed" || !reflect.DeepEqual(got["meta"], want) {
		t.Fatal(got)
	}
}
