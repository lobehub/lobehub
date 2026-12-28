package gateway

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/lobehub/lobehub/go/agent/testticket"
)

func replicaConfig(t *testing.T) Config {
	t.Helper()
	addr := os.Getenv("GO_TEST_REDIS_URL")
	if addr == "" {
		t.Skip("run with a disposable GO_TEST_REDIS_URL for replica tests")
	}
	return Config{ServiceToken: rand.Text() + rand.Text(), AdminToken: rand.Text() + rand.Text(), Keys: testticket.Keys(),
		AllowedOrigins: []string{"https://example.test"}, Cluster: &ClusterConfig{RedisURL: addr, DeploymentID: rand.Text()}}
}

func replica(t *testing.T, cfg Config) *testServer {
	t.Helper()
	gw, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(gw)
	t.Cleanup(func() { gw.Close(); ts.Close() })
	return &testServer{gw, ts.URL, Init{OperationID: "op1", UserID: "owner", StreamID: "s1", Epoch: 1, AgentID: "agent", TopicID: "topic"}}
}

func receiveKind(t *testing.T, ws *websocket.Conn, kind string) map[string]any {
	t.Helper()
	ctx, stop := context.WithTimeout(t.Context(), 7*time.Second)
	defer stop()
	for {
		var frame map[string]any
		if err := wsjson.Read(ctx, ws, &frame); err != nil {
			t.Fatalf("reading %s: %v", kind, err)
		}
		if frame["type"] == "op_lifecycle" {
			continue
		}
		if frame["type"] != kind {
			t.Fatalf("expected %s got %v", kind, frame)
		}
		return frame
	}
}

func TestReplicasSubscribeHandoffReplay(t *testing.T) {
	cfg := replicaConfig(t)
	a, b := replica(t, cfg), replica(t, cfg)
	sub := request{Type: "subscribe", OperationID: "op1"}
	page := b.dial(t, "owner")
	write(t, page, sub)
	if resume := read(t, page, "resume_complete"); resume["pending"] != true {
		t.Fatal(resume)
	}
	first := a.publisher(t, a.init)
	if resume := receiveKind(t, page, "resume_complete"); resume["status"] != "running" {
		t.Fatal(resume)
	}
	for range 2 {
		publish(t, first, "id1", event("stream_chunk", "hello"))
	}
	if msg := receiveKind(t, page, "agent_event"); msg["id"] != "1" {
		t.Fatal(msg)
	}
	newer := b.init
	newer.Epoch, newer.StreamID = 2, "s2"
	second := b.publisher(t, newer)
	if err := first.Publish(t.Context(), "bad", event("stream_chunk", "stale")); err == nil {
		t.Fatal("old generation published")
	}
	if _, err := Open(t.Context(), a.url, cfg.ServiceToken, "", a.init); err == nil {
		t.Fatal("old generation obtained a writer")
	}
	publish(t, second, "id2", event("stream_chunk", "world"))
	if msg := receiveKind(t, page, "agent_event"); msg["id"] != "2" {
		t.Fatal(msg)
	}
	page.CloseNow()
	if err := second.End(t.Context(), "end", json.RawMessage(done)); err != nil {
		t.Fatal(err)
	}
	same := a.publisher(t, newer)
	if err := same.End(t.Context(), "end", json.RawMessage(done)); err != nil {
		t.Fatal(err)
	}
	late := a.dial(t, "owner")
	sub.LastEventID = "1"
	write(t, late, sub)
	for _, id := range []string{"2", "3"} {
		if msg := receiveKind(t, late, "agent_event"); msg["id"] != id {
			t.Fatal(msg)
		}
	}
	if msg := receiveKind(t, late, "session_complete"); msg["id"] != "4" {
		t.Fatal(msg)
	}
	if resume := receiveKind(t, late, "resume_complete"); resume["status"] != "completed" || resume["gap"] != false {
		t.Fatal(resume)
	}
}

func TestReplicasRestrictedViewsAndRevocation(t *testing.T) {
	cfg := replicaConfig(t)
	a, b := replica(t, cfg), replica(t, cfg)
	p := a.publisher(t, a.init)
	publish(t, p, "owner", event("stream_chunk", "private"))
	publish(t, p, "e1", json.RawMessage(`{"operationId":"op1","type":"loop_view","data":{"scope":"workspace","turn":"op1","generation":1,"epoch":1,"viewSeq":1,"eventId":"e1","baseRev":2,"entity":"private","entityVersion":1,"kind":"history.committed","payload":{"historyRev":3,"args":"private"}}}`))
	sub := request{Type: "subscribe", OperationID: "op1"}
	other := b.dial(t, "other")
	write(t, other, sub)
	receiveKind(t, other, "subscribe_failed")
	member := b.scopedSocket(t, "member", "workspace", "op1")
	write(t, member, sub)
	msg := receiveKind(t, member, "agent_event")
	if strings.Contains(string(encode(msg)), "private") || msg["id"] != "1" {
		t.Fatal(msg)
	}
	receiveKind(t, member, "resume_complete")
	req, _ := http.NewRequestWithContext(t.Context(), "POST", a.url+"/internal/v1/revoke", strings.NewReader(`{"operationId":"op1","userId":"member"}`))
	req.Header.Set("Authorization", "Bearer "+cfg.ServiceToken)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 204 {
		t.Fatal(res.StatusCode)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	for {
		_, _, err = member.Read(ctx)
		if err != nil {
			break
		}
	}
	if ctx.Err() != nil {
		t.Fatal("revocation did not close remote socket")
	}
	snap, err := b.cluster.read(ctx, "op1", "workspace", 0, []string{"member"})
	if err != nil || snap.revoked["member"] == 0 {
		t.Fatal("revocation missing")
	}
}

func TestReplicasDroppedNoticeAndExpiredTail(t *testing.T) {
	cfg := replicaConfig(t)
	a, b := replica(t, cfg), replica(t, cfg)
	silent := cluster{db: a.cluster.db, prefix: a.cluster.prefix, channel: a.cluster.channel + ":miss"}
	if code := silent.open(t.Context(), a.init, "writer", &viewCursors{}); code != "" {
		t.Fatal(code)
	}
	page := b.dial(t, "owner")
	write(t, page, request{Type: "subscribe", OperationID: "op1"})
	receiveKind(t, page, "resume_complete")
	if code := silent.publish(t.Context(), a.init, frame{Type: "publish", EventID: "e", Event: event("stream_chunk", "payload")}, "writer"); code != "" {
		t.Fatal(code)
	}
	if msg := receiveKind(t, page, "agent_event"); msg["id"] != "1" {
		t.Fatal(msg)
	}
	if b.cluster.repairs.Load() == 0 {
		t.Fatal("missing repair")
	}
	key := a.cluster.prefix + "view:{" + fingerprint("op1") + "}:history:" + fingerprint("owner")
	if err := a.cluster.db.Del(t.Context(), key).Err(); err != nil {
		t.Fatal(err)
	}
	reconnect := a.dial(t, "owner")
	write(t, reconnect, request{Type: "subscribe", OperationID: "op1"})
	if msg := receiveKind(t, reconnect, "resume_complete"); msg["gap"] != true {
		t.Fatal(msg)
	}
}

func TestRejectInsecureRedis(t *testing.T) {
	for _, endpoint := range []string{"redis://redis.internal:6379", "http://127.0.0.1:6379", "rediss://service?skip_verify=true"} {
		if c, err := newCluster(ClusterConfig{RedisURL: endpoint, DeploymentID: "deploy"}); err == nil {
			c.db.Close()
			t.Fatal("unsafe endpoint")
		}
	}
}
