package agentgateway

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/lobehub/lobehub/go/internal/testutil/testpeer"
	"github.com/lobehub/lobehub/go/internal/testutil/testticket"
)

func TestPublisherReplacementReleasesSilentWriter(t *testing.T) {
	cfg := Config{ServiceToken: rand.Text() + rand.Text(), Keys: testticket.Keys(), MaxPublishers: 1}
	for _, newEpoch := range []bool{false, true} {
		t.Run(fmt.Sprintf("standalone/new-epoch=%t", newEpoch), func(t *testing.T) {
			s := replica(t, cfg)
			testSilentWriter(t, s, s, newEpoch)
		})
	}
	t.Run("replica", func(t *testing.T) {
		cfg := replicaConfig(t)
		testSilentWriter(t, replica(t, cfg), replica(t, cfg), true)
	})
	t.Run("edge", func(t *testing.T) {
		testpeer.Fixtures(t)
		cfg.AgentBridge = &testpeer.Start(t, testpeer.Options{Role: "agent"}).Config
		s := replica(t, cfg)
		testSilentWriter(t, s, s, true)
	})
}

func testSilentWriter(t *testing.T, first, next *testServer, newEpoch bool) {
	t.Helper()
	ctx := t.Context()
	init := first.init
	init.OperationID = "op_1798459200000_agt_a_tpc_reconnect_go_0123456789abcdef"
	init.Scope = "owner"
	original := first.publisher(t, init)
	invalid := init
	invalid.UserID = "other"
	if p, e := Open(ctx, next.url, next.cfg.ServiceToken, "", nil, invalid); e == nil {
		p.Close()
		t.Fatal("conflicting user displaced the writer")
	}
	frame := func(kind string) json.RawMessage {
		return encode(map[string]any{"operationId": init.OperationID, "type": kind, "stepIndex": 0, "timestamp": 10, "data": map[string]string{"content": "once", "reason": "done"}})
	}
	publish(t, original, "chunk", frame("stream_chunk"))
	if newEpoch {
		init.Epoch++
		init.StreamID = "next"
	}
	replacement := next.publisher(t, init)
	// Do not write or close the displaced client. Its TCP connection can
	// survive a lost route while the replacement completes the operation.
	wait, stop := context.WithTimeout(ctx, 2*time.Second)
	defer stop()
	if _, _, err := original.ws.Read(wait); err == nil || wait.Err() != nil {
		t.Fatal("gateway did not actively disconnect a superseded writer", err)
	}
	publish(t, replacement, "chunk", frame("stream_chunk"))
	if err := replacement.End(ctx, "terminal", frame("agent_runtime_end")); err != nil {
		t.Fatal(err)
	}
	for _, s := range []*testServer{first, next} {
		if err := s.Drain(wait); err != nil || s.stats()["active_publish_streams"] != 0 {
			t.Fatal("displaced writer blocked drain", s.stats(), err)
		}
	}
}

func TestCompletedHistoryPressurePreservesFences(t *testing.T) {
	s := newTestServer(t)
	init := s.init
	p := s.publisher(t, init)
	chunk := event("stream_chunk", "once")
	publish(t, p, "chunk", chunk)
	v := viewEvent{Scope: "workspace", Turn: init.OperationID, Generation: 1, Epoch: init.Epoch, ViewSeq: 9, EventID: "summary", Entity: "x", Kind: "turn.updated", Payload: encode(map[string]string{"status": "running"})}
	publish(t, p, "summary", encode(map[string]any{"operationId": init.OperationID, "type": "turn_view", "data": v}))
	if err := p.End(t.Context(), "end", json.RawMessage(done)); err != nil {
		t.Fatal(err)
	}
	// Fill the actual cache without using a few thousand host TCP ports.
	for i := range maxOperations {
		seed := init
		seed.OperationID = fmt.Sprintf("recent-%d", i)
		if code := s.open(nil, seed, &viewCursors{}); code != "" {
			t.Fatalf("admission after %d completed operations: %s", i+1, code)
		}
		if code := s.publish(nil, seed, frame{Type: "end", EventID: "end", Event: json.RawMessage(done)}); code != "" {
			t.Fatal(code)
		}
	}
	fresh := init
	fresh.OperationID = "fresh"
	active := s.publisher(t, fresh)
	publish(t, active, "chunk", chunk)
	for _, ws := range []*websocket.Conn{s.dial(t, "owner"), s.scopedSocket(t, "reader", "workspace", init.OperationID)} {
		write(t, ws, request{Type: "subscribe", OperationID: init.OperationID, LastEventID: "1"})
		if m := read(t, ws, "resume_complete"); m["status"] != "completed" || m["gap"] != true {
			t.Fatalf("missing snapshot repair notice: %v", m)
		}
	}
	wrong := s.dial(t, "other")
	write(t, wrong, request{Type: "subscribe", OperationID: init.OperationID})
	read(t, wrong, "subscribe_failed")
	replay := s.publisher(t, init)
	if _, seq := replay.ViewCursors(); seq != 9 {
		t.Fatal("lost workspace watermark", seq)
	}
	publish(t, replay, "chunk", chunk)
	if err := replay.End(t.Context(), "end", json.RawMessage(done)); err != nil {
		t.Fatal("lost acknowledgement", err)
	}
	conflict := s.publisher(t, init)
	if err := conflict.Publish(t.Context(), "chunk", event("stream_chunk", "different")); err == nil || !strings.Contains(err.Error(), "event_conflict") {
		t.Fatal("forgotten digest", err)
	}
	newer := init
	newer.Epoch++
	newer.StreamID = "later"
	late := s.publisher(t, newer)
	if err := late.Publish(t.Context(), "new", chunk); err == nil || !strings.Contains(err.Error(), "already_ended") {
		t.Fatal("terminal operation revived", err)
	}
	if old, err := Open(t.Context(), s.url, s.cfg.ServiceToken, "", nil, init); err == nil {
		old.Close()
		t.Fatal("old epoch returned")
	}
	if err := active.End(t.Context(), "end", json.RawMessage(done)); err != nil {
		t.Fatal(err)
	}
	wait, stop := context.WithTimeout(t.Context(), 2*time.Second)
	defer stop()
	if err := s.Drain(wait); err != nil {
		t.Fatal(err)
	}
	s.reap(time.Now().Add(2 * retention))
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.ops) != 0 || s.totalKeys != 0 || s.replay.bytes != 0 || s.replay.order.Len() != 0 {
		t.Fatal("expiration kept detached state")
	}
}
