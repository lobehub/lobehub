package gateway

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/golang-jwt/jwt/v5"
)

type testServer struct {
	*Server
	url  string
	init Init
}

func newTestServer(t *testing.T) *testServer {
	t.Helper()
	server, err := New(Config{
		ServiceToken:   rand.Text() + rand.Text(),
		JWTSecret:      rand.Text() + rand.Text(),
		AllowedOrigins: []string{"https://example.test"},
	})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(server)
	t.Cleanup(func() { _ = server.Close(); ts.Close() })
	return &testServer{server, ts.URL, Init{OperationID: "op1", UserID: "owner", StreamID: "s1", Epoch: 1, AgentID: "agent", TopicID: "topic"}}
}

func validClaims(userID string) jwt.RegisteredClaims {
	now := time.Now()
	return jwt.RegisteredClaims{
		Issuer: ticketIssuer, Audience: jwt.ClaimStrings{ticketAudience}, Subject: userID,
		IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(5 * time.Minute)),
	}
}

func sign(t *testing.T, claims jwt.RegisteredClaims, key string) string {
	t.Helper()
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(key))
	if err != nil {
		t.Fatal(err)
	}
	return token
}

func (s *testServer) dial(t *testing.T, user string) *websocket.Conn {
	t.Helper()
	token := sign(t, validClaims(user), s.cfg.JWTSecret)
	ws, _, err := websocket.Dial(t.Context(), s.url+browserPath+"?clientId=client&token="+token, &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": {"https://example.test"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	ws.SetReadLimit(maxFrameSize + 1024)
	t.Cleanup(func() { _ = ws.CloseNow() })
	msg := read(t, ws, "ready")
	if msg["userId"] != user || msg["protocol"] != float64(2) || msg["connectionId"] == "" {
		t.Fatalf("bad ready: %v", msg)
	}
	return ws
}

func write(t *testing.T, ws *websocket.Conn, value any) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	if err := wsjson.Write(ctx, ws, value); err != nil {
		t.Fatal(err)
	}
}

func read(t *testing.T, ws *websocket.Conn, kind string) map[string]any {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	var data map[string]any
	if err := wsjson.Read(ctx, ws, &data); err != nil {
		t.Fatalf("reading %s: %v", kind, err)
	}
	if data["type"] != kind {
		t.Fatalf("want %q, got %v", kind, data)
	}
	return data
}

func (s *testServer) publisher(t *testing.T, init Init) *Publisher {
	t.Helper()
	p, err := Open(t.Context(), s.url+"/", s.cfg.ServiceToken, "", init)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = p.Close() })
	return p
}

func publish(t *testing.T, p *Publisher, key string, event json.RawMessage) {
	t.Helper()
	if err := p.Publish(t.Context(), key, event); err != nil {
		t.Fatal(err)
	}
}

func event(kind, value string) json.RawMessage {
	return json.RawMessage(fmt.Sprintf(`{"type":%q,"data":{"content":%q},"timestamp":1811000000000,"stepIndex":0}`, kind, value))
}

const done = `{"type":"agent_runtime_end","data":{"reason":"done"},"timestamp":1811000000001,"stepIndex":0}`

// A page that did not start a run tells from this whose run it is.
func TestTheNoticeOfARunSaysWhereItBelongs(t *testing.T) {
	s := newTestServer(t)
	s.init.ThreadID, s.init.GroupID, s.init.ParentOperationID = "thread", "group", "op0"
	ws := s.dial(t, "owner")
	write(t, ws, request{Type: "subscribe", OperationID: s.init.OperationID})
	read(t, ws, "resume_complete")
	s.publisher(t, s.init)
	meta := read(t, ws, "op_lifecycle")["meta"].(map[string]any)
	if want := map[string]any{"agentId": "agent", "groupId": "group", "parentOperationId": "op0", "threadId": "thread", "topicId": "topic"}; !reflect.DeepEqual(meta, want) {
		t.Fatalf("got %v, want %v", meta, want)
	}
}

func TestPendingSubscribeAuthReplayAndEnd(t *testing.T) {
	s := newTestServer(t)
	a := s.dial(t, "owner")
	other := s.dial(t, "other")
	sub := request{Type: "subscribe", OperationID: s.init.OperationID}
	for _, ws := range []*websocket.Conn{a, other} {
		write(t, ws, sub)
		m := read(t, ws, "resume_complete")
		if m["pending"] != true || m["gap"] != false || m["status"] != nil {
			t.Fatalf("wrong pending: %v", m)
		}
	}
	p := s.publisher(t, s.init)
	if m := read(t, other, "subscribe_failed"); m["reason"] != "forbidden" {
		t.Fatalf("owner mismatch accepted: %v", m)
	}
	write(t, other, sub)
	read(t, other, "subscribe_failed")
	if m := read(t, a, "op_lifecycle"); m["status"] != "running" || m["meta"].(map[string]any)["topicId"] != "topic" {
		t.Fatalf("missing metadata: %v", m)
	}
	if m := read(t, a, "resume_complete"); m["status"] != "running" || m["pending"] != nil {
		t.Fatalf("wrong live resume: %v", m)
	}
	publish(t, p, "start", event("stream_start", ""))
	publish(t, p, "text", event("stream_chunk", "hello"))
	publish(t, p, "text", event("stream_chunk", "hello"))
	for _, id := range []string{"1", "2"} {
		if m := read(t, a, "agent_event"); m["id"] != id || m["operationId"] != "op1" {
			t.Fatalf("bad sequence: %v", m)
		}
	}
	_ = a.CloseNow()
	publish(t, p, "more", event("stream_chunk", " world"))
	if err := p.End(t.Context(), "final", json.RawMessage(done)); err != nil {
		t.Fatal(err)
	}
	// A lost terminal acknowledgement must not reopen the session.
	p = s.publisher(t, s.init)
	if err := p.End(t.Context(), "final", json.RawMessage(done)); err != nil {
		t.Fatal(err)
	}
	p = s.publisher(t, s.init)
	if err := p.Publish(t.Context(), "late", event("stream_chunk", "late")); err == nil {
		t.Fatal("accepted late publish")
	}
	b := s.dial(t, "owner")
	sub.LastEventID = "2"
	write(t, b, sub)
	if m := read(t, b, "agent_event"); m["id"] != "3" || m["event"].(map[string]any)["data"].(map[string]any)["content"] != " world" {
		t.Fatalf("wrong replay: %v", m)
	}
	if m := read(t, b, "agent_event"); m["id"] != "4" || m["event"].(map[string]any)["type"] != "agent_runtime_end" {
		t.Fatalf("wrong terminal: %v", m)
	}
	if m := read(t, b, "session_complete"); m["id"] != "5" {
		t.Fatalf("wrong marker: %v", m)
	}
	if m := read(t, b, "resume_complete"); m["status"] != "completed" || m["gap"] != false {
		t.Fatalf("bad terminal resume: %v", m)
	}
	sub.LastEventID = "5"
	write(t, b, sub)
	if m := read(t, b, "resume_complete"); m["status"] != "completed" {
		t.Fatalf("missing status at tail: %v", m)
	}
	// A different identity must not receive even the existence-only lifecycle feed.
	write(t, other, request{Type: "heartbeat"})
	read(t, other, "heartbeat_ack")
}

func TestPreviousGatewayCursorCannotHideCompletion(t *testing.T) {
	s := newTestServer(t)
	b := s.dial(t, "owner")
	write(t, b, request{Type: "subscribe", OperationID: "op1", LastEventID: "42"})
	read(t, b, "resume_complete")
	p := s.publisher(t, s.init)
	read(t, b, "op_lifecycle")
	if m := read(t, b, "resume_complete"); m["gap"] != true {
		t.Fatal("lost cursor was not surfaced")
	}
	if err := p.End(t.Context(), "final", json.RawMessage(done)); err != nil {
		t.Fatal(err)
	}
	if m := read(t, b, "resume_complete"); m["gap"] != true || m["status"] != "completed" {
		t.Fatalf("terminal gap missing %v", m)
	}
}

func TestFencingAndConflictingEvents(t *testing.T) {
	s := newTestServer(t)
	original := s.publisher(t, s.init)
	publish(t, original, "same", event("stream_chunk", "once"))
	s.mu.Lock()
	previous, identity := s.ops[s.init.OperationID].publisher, s.ops[s.init.OperationID].Init
	s.mu.Unlock()
	takeover := s.init
	takeover.Epoch++
	takeover.StreamID = "next"
	next := s.publisher(t, takeover)
	// A frame may have passed transport decoding before the takeover.
	stale := frame{Type: "publish", EventID: "bad", Event: event("stream_chunk", "stale")}
	if code := s.publish(previous, identity, stale); code != "stale_publisher" {
		t.Fatalf("in-flight stale frame: %s", code)
	}
	if err := original.Publish(t.Context(), stale.EventID, stale.Event); err == nil {
		t.Fatal("stale stream accepted")
	}
	for _, change := range []func(*Init){
		func(i *Init) { i.UserID = "other" },
		func(i *Init) { i.TopicID = "other" },
		func(i *Init) { i.AgentID = "other" },
		func(i *Init) { i.StreamID = "other" },
		func(i *Init) { i.Epoch = 1 },
	} {
		i := takeover
		change(&i)
		if p, err := Open(t.Context(), s.url, s.cfg.ServiceToken, "", i); err == nil {
			_ = p.Close()
			t.Fatal("bad init accepted")
		}
	}
	publish(t, next, "same", event("stream_chunk", "once"))
	if err := next.Publish(t.Context(), "same", event("stream_chunk", "twice")); err == nil || !strings.Contains(err.Error(), "event_conflict") {
		t.Fatalf("changed retry: %v", err)
	}
	for _, bad := range []string{
		`{"type":"stream_chunk","operationId":"other","data":{}}`,
		`{"type":"tool_execute","data":{}}`, done,
	} {
		p := s.publisher(t, takeover)
		if err := p.Publish(t.Context(), "invalid", json.RawMessage(bad)); err == nil {
			t.Fatalf("bad event accepted: %s", bad)
		}
	}
	p := s.publisher(t, takeover)
	if err := p.End(t.Context(), "done", json.RawMessage(`{"type":"agent_runtime_end","data":{"reason":"interrupted"}}`)); err != nil {
		t.Fatal(err)
	}
	b := s.dial(t, "owner")
	write(t, b, request{Type: "subscribe", OperationID: "op1", LastEventID: "3"})
	if m := read(t, b, "resume_complete"); m["status"] != "interrupted" || m["gap"] != false {
		t.Fatalf("unexpected end: %v", m)
	}
}

func TestReplayAndLivePublishShareOneOrder(t *testing.T) {
	s := newTestServer(t)
	p := s.publisher(t, s.init)
	publish(t, p, "1", event("stream_start", ""))
	a, b := s.dial(t, "owner"), s.dial(t, "owner")
	write(t, a, request{Type: "subscribe", OperationID: "op1"})
	read(t, a, "agent_event")
	read(t, a, "resume_complete")
	write(t, a, request{Type: "unsubscribe", OperationID: "op1"})
	write(t, a, request{Type: "heartbeat"})
	read(t, a, "heartbeat_ack")
	errs := make(chan error, 1)
	go func() {
		for i := 2; i <= 100; i++ {
			id := strconv.Itoa(i)
			if err := p.Publish(t.Context(), id, event("stream_chunk", id)); err != nil {
				errs <- err
				return
			}
		}
		errs <- nil
	}()
	write(t, b, request{Type: "subscribe", OperationID: "op1"})
	if err := <-errs; err != nil {
		t.Fatal(err)
	}
	write(t, b, request{Type: "heartbeat"})
	resumed := false
	seq := 0
	for {
		var m struct {
			Type string
			ID   string
		}
		ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
		err := wsjson.Read(ctx, b, &m)
		cancel()
		if err != nil {
			t.Fatal(err)
		}
		if m.Type == "heartbeat_ack" {
			break
		}
		if m.Type == "resume_complete" && !resumed {
			resumed = true
			continue
		}
		seq++
		if m.Type != "agent_event" || m.ID != strconv.Itoa(seq) {
			t.Fatalf("sequence break at %d: %v", seq, m)
		}
	}
	if !resumed || seq != 100 {
		t.Fatalf("resume %v, seq %d", resumed, seq)
	}
	write(t, a, request{Type: "heartbeat"})
	read(t, a, "heartbeat_ack")
}

// Escaped HTML takes up to six times the space of the text a sender measured.
func TestAPageOfHTMLArrives(t *testing.T) {
	s := newTestServer(t)
	p := s.publisher(t, s.init)
	b := s.dial(t, "owner")
	write(t, b, request{Type: "subscribe", OperationID: "op1"})
	read(t, b, "resume_complete")
	text := strings.Repeat("<&>", (maxFrameSize-1024)/3)
	publish(t, p, "1", event("stream_end", text))
	got := read(t, b, "agent_event")["event"].(map[string]any)["data"].(map[string]any)["content"]
	if got != text {
		t.Fatal("the text changed")
	}
}

// The gateway would close the connection without a word.
func TestAnEventBeyondTheFrameLimitIsRefused(t *testing.T) {
	s := newTestServer(t)
	p := s.publisher(t, s.init)
	var refused *Rejection
	if err := p.Publish(t.Context(), "1", event("stream_end", strings.Repeat("a", maxFrameSize))); !errors.As(err, &refused) || refused.Code != TooLarge || refused.Lost() {
		t.Fatal(err)
	}
	publish(t, p, "2", event("stream_end", "small"))
}

func TestReplayBoundAndRetention(t *testing.T) {
	s := newTestServer(t)
	p := s.publisher(t, s.init)
	// A short number of large chunks exceeds the per-op byte budget.
	data := event("stream_chunk", strings.Repeat("a", maxFrameSize-1024))
	for i := range 3 {
		publish(t, p, strconv.Itoa(i), data)
	}
	b := s.dial(t, "owner")
	write(t, b, request{Type: "subscribe", OperationID: "op1"})
	for _, want := range []string{"2", "3"} {
		if m := read(t, b, "agent_event"); m["id"] != want {
			t.Fatalf("want %s, got %v", want, m["id"])
		}
	}
	if m := read(t, b, "resume_complete"); m["gap"] != true {
		t.Fatal("missing truncation marker")
	}
	s.reap(time.Now().Add(time.Hour))
	publish(t, p, "last", event("stream_end", ""))
	if err := p.Close(); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(time.Second)
	for {
		s.mu.Lock()
		active := s.ops["op1"].publisher != nil
		s.mu.Unlock()
		if !active {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("publisher not released")
		}
		time.Sleep(time.Millisecond)
	}
	s.reap(time.Now().Add(time.Hour))
	s.mu.Lock()
	if len(s.ops) != 0 || len(s.subscribers) != 0 || s.totalKeys != 0 || s.replay.bytes != 0 {
		t.Error("retained operation past its expiry")
	}
	s.mu.Unlock()
	read(t, b, "agent_event")
	if m := read(t, b, "op_lifecycle"); m["status"] != "gone" {
		t.Fatal("no invalidation")
	}
}
