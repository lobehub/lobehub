package agentgateway

import (
	"context"
	"crypto/rand"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/testutil/testpeer"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

// A gateway that lost a Worker can still have a live tunnel to the same
// operation DO. Taking over via a second gateway must not close the observer.
func TestLocalAgentPeerRetiresSupersededWorker(t *testing.T) {
	testpeer.Fixtures(t)
	cfg := Config{Keys: testticket.Keys(), ServiceToken: rand.Text() + rand.Text(), AgentBridge: &testpeer.Start(t, testpeer.Options{Role: "agent"}).Config}
	start := func() (*Server, string) {
		t.Helper()
		proxy, e := New(cfg)
		if e != nil {
			t.Fatal(e)
		}
		server := httptest.NewServer(proxy)
		t.Cleanup(func() { proxy.Close(); server.Close() })
		return proxy, server.URL
	}
	original, first := start()
	_, second := start()
	init := Init{OperationID: "op_1798459200000_agt_a_tpc_bridge_takeover_go_0123456789abcdef", Scope: "owner", StreamID: "shared", Epoch: 1, UserID: "owner"}
	connect := func(base string) *Publisher {
		t.Helper()
		p, e := Open(t.Context(), base, cfg.ServiceToken, "", nil, init)
		if e != nil {
			t.Fatal(e)
		}
		t.Cleanup(func() { p.Close() })
		return p
	}
	prior := connect(first)
	observer, err := original.agentPeer.Acquire(init.OperationID, init.UserID, "observer", 1)
	if err != nil {
		t.Fatal(err)
	}
	defer observer.Close()
	replacement := connect(second)
	wait, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	if _, _, err = prior.ws.Read(wait); err == nil || wait.Err() != nil {
		t.Fatal("old Worker was not disconnected", err)
	}
	var result struct{ Allowed bool }
	if err = observer.Call(wait, "observe", map[string]string{"operationId": init.OperationID, "actorId": "observer"}, &result); err != nil || !result.Allowed {
		t.Fatal("observer lost access", err)
	}
	observer.Close()
	until := time.Now().Add(2 * time.Second)
	for {
		if peers, _ := original.agentPeer.Stats(); peers == 0 {
			break
		}
		if time.Now().After(until) {
			t.Fatal("displaced gateway kept a bridge open")
		}
		time.Sleep(10 * time.Millisecond)
	}
	end := encode(map[string]any{"operationId": init.OperationID, "type": "agent_runtime_end", "timestamp": 1, "stepIndex": 0, "data": map[string]string{"reason": "done"}})
	if err = replacement.End(t.Context(), "end", end); err != nil {
		t.Fatal("replacement lost authority", err)
	}
}
