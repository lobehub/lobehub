package agentgateway

import (
	"crypto/rand"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/lobehub/lobehub/go/internal/testutil/testpeer"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

// A Worker can lose its local view watermark after forwarding an event. The
// gateway's open ACK must report exactly the lanes accepted before takeover.
func TestPublisherCursors(t *testing.T) {
	t.Run("single", func(t *testing.T) {
		s := newTestServer(t)
		testCursorHandoff(t, s, s)
	})
	t.Run("replica", func(t *testing.T) {
		cfg := replicaConfig(t)
		testCursorHandoff(t, replica(t, cfg), replica(t, cfg))
	})
	t.Run("edge", func(t *testing.T) {
		testpeer.Fixtures(t)
		cfg := Config{Keys: testticket.Keys(), ServiceToken: rand.Text() + rand.Text(), AgentBridge: &testpeer.Start(t, testpeer.Options{Role: "agent"}).Config}
		testCursorHandoff(t, replica(t, cfg), replica(t, cfg))
	})
}

func testCursorHandoff(t *testing.T, a, b *testServer) {
	t.Helper()
	check := func(p *Publisher, owner, public uint64) {
		t.Helper()
		if x, y := p.ViewCursors(); x != owner || y != public {
			t.Fatalf("got owner=%d public=%d want %d and %d", x, y, owner, public)
		}
	}
	for _, scope := range []string{"owner", "visitor"} {
		init := Init{OperationID: "op_1798459200000_agt_a_tpc_cursor_" + scope + "_go_0123456789abcdef", StreamID: "stream", Scope: scope, Epoch: 5, UserID: "user"}
		p := a.publisher(t, init)
		check(p, 0, 0)
		emit := func(s string, seq uint64) {
			t.Helper()
			id := fmt.Sprintf("e-%s-%d", s, seq)
			v := viewEvent{Scope: s, Turn: init.OperationID, Generation: 1, Epoch: init.Epoch, ViewSeq: seq, EventID: id, Entity: init.OperationID, EntityVersion: seq, Kind: "turn.updated", Payload: encode(map[string]string{"status": "running"})}
			publish(t, p, id, encode(map[string]any{"operationId": init.OperationID, "type": "turn_view", "timestamp": 10, "stepIndex": 0, "data": v}))
		}
		var owner uint64
		if scope == "owner" {
			emit("owner", 17)
			emit("workspace", 3)
			owner = 17
		} else {
			emit("visitor", 3)
		}
		check(p, 0, 0) // The first publisher's snapshot is immutable.
		if err := p.Close(); err != nil {
			t.Fatal(err)
		}
		p = b.publisher(t, init)
		check(p, owner, 3)
		emit(scope, 25)
		check(p, owner, 3)
		if scope == "owner" {
			check(a.publisher(t, init), 25, 3)
		} else {
			check(a.publisher(t, init), 0, 25)
		}
		init.Epoch++
		init.StreamID = "next"
		check(b.publisher(t, init), 0, 0)
	}
}

func TestLegacyPublisherAckHasNoViewWatermark(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer ws.CloseNow()
		var f frame
		if wsjson.Read(t.Context(), ws, &f) != nil {
			return
		}
		_ = wsjson.Write(t.Context(), ws, map[string]string{"type": "ack"})
		_, _, _ = ws.Read(t.Context())
	}))
	defer server.Close()
	p, err := Open(t.Context(), server.URL, "test", "", nil, Init{Epoch: 1})
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	if x, y := p.ViewCursors(); x != 0 || y != 0 {
		t.Fatal(x, y)
	}
}
