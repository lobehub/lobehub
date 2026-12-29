package gateway

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/agent/testredis"
)

// Messages between gateways are hints. Without them a gateway finds what
// changed when it looks at the turns that its pages follow.
func TestNoGatewayIsTold(t *testing.T) {
	setup := func(t *testing.T) (a, b *testServer) {
		cfg := replicaConfig(t)
		a, b = replica(t, cfg), replica(t, cfg)
		testredis.Mute(a.cluster.db)
		testredis.Mute(b.cluster.db)
		return a, b
	}
	sub := request{Type: "subscribe", OperationID: "op1"}

	t.Run("a turn ends", func(t *testing.T) {
		a, b := setup(t)
		p := a.publisher(t, a.init)
		page := b.dial(t, "owner")
		write(t, page, sub)
		receiveKind(t, page, "resume_complete")
		publish(t, p, "e", event("stream_chunk", "text"))
		if err := p.End(t.Context(), "end", json.RawMessage(done)); err != nil {
			t.Fatal(err)
		}
		receiveKind(t, page, "agent_event")
		receiveKind(t, page, "agent_event")
		receiveKind(t, page, "session_complete")
		if end := receiveKind(t, page, "resume_complete"); end["status"] != "completed" || end["gap"] != false {
			t.Fatal(end)
		}
		if a.stats()["dropped_notices"] == 0 {
			t.Fatal("nobody counted it")
		}
	})

	t.Run("a user loses access", func(t *testing.T) {
		a, b := setup(t)
		a.publisher(t, a.init)
		member := b.scopedSocket(t, "member", "workspace", "op1")
		write(t, member, sub)
		receiveKind(t, member, "resume_complete")
		req, _ := http.NewRequestWithContext(t.Context(), "POST", a.url+"/internal/v1/revoke", strings.NewReader(`{"operationId":"op1","userId":"member"}`))
		req.Header.Set("Authorization", "Bearer "+a.cfg.ServiceToken)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != http.StatusNoContent {
			t.Fatal(res.StatusCode)
		}
		ctx, stop := context.WithTimeout(t.Context(), 7*time.Second)
		defer stop()
		for err = nil; err == nil; {
			_, _, err = member.Read(ctx)
		}
		if ctx.Err() != nil {
			t.Fatal("the page still follows the turn")
		}
	})

	t.Run("another worker takes over", func(t *testing.T) {
		a, b := setup(t)
		old := a.publisher(t, a.init)
		next := a.init
		next.Epoch, next.StreamID = 2, "s2"
		p := b.publisher(t, next)
		if err := old.Publish(t.Context(), "late", event("stream_chunk", "late")); err == nil || !strings.Contains(err.Error(), "stale") {
			t.Fatalf("the worker before still writes: %v", err)
		}
		publish(t, p, "e", event("stream_chunk", "text"))
	})
}
