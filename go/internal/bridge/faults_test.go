package bridge

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

type testAction struct {
	ID    string `json:"dispatchId"`
	Input string `json:"arguments"`
}

func (a testAction) ProbePayload() any {
	return map[string]string{"dispatchId": a.ID}
}

func TestLostDeviceAckOnlyProbesOriginalAction(t *testing.T) {
	var writes, probes atomic.Int32
	p, dials := rolePool(t, "device", func(ws *websocket.Conn) {
		var f frame
		if wsjson.Read(t.Context(), ws, &f) != nil {
			return
		}
		p := f.Payload.(map[string]any)
		if p["dispatchId"] != "stable" {
			t.Error("dispatch identity changed")
		}
		switch f.Type {
		case "dispatch":
			if p["arguments"] != "private" {
				t.Error("missing arguments")
			}
			writes.Add(1)
			return
		case "probe":
			if len(p) != 1 {
				t.Error("executable input sent with probe")
			}
			probes.Add(1)
		default:
			t.Error("unexpected request", f.Type)
		}
		_ = wsjson.Write(t.Context(), ws, reply{Type: "ack", Seq: f.Seq, ID: f.ID, Payload: json.RawMessage(`{"status":"pending"}`)})
		_, _, _ = ws.Read(t.Context())
	})
	var result struct{ Status string }
	if err := acquire(t, p).Call(t.Context(), "dispatch", testAction{ID: "stable", Input: "private"}, &result); err != nil || result.Status != "pending" {
		t.Fatal(result, err)
	}
	if writes.Load() != 1 || probes.Load() != 1 || dials.Load() != 2 {
		t.Fatal(writes.Load(), probes.Load(), dials.Load())
	}
}

func TestBatchReuseIsolatedTargetsAndPeerObservedClose(t *testing.T) {
	var closed atomic.Int32
	p, dials := testPool(t, func(ws *websocket.Conn) {
		defer closed.Add(1)
		for {
			var f frame
			if wsjson.Read(t.Context(), ws, &f) != nil {
				return
			}
			if wsjson.Write(t.Context(), ws, reply{Type: "ack", ID: f.ID, Seq: f.Seq}) != nil {
				return
			}
		}
	})
	first := acquire(t, p)
	other, err := p.Acquire("target-2", "scope", rand.Text(), 1)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	for i := range 100 {
		for _, stream := range []*Stream{first, other} {
			if err = stream.Call(t.Context(), "batch", i, nil); err != nil {
				t.Fatal(err)
			}
		}
	}
	if dials.Load() != 2 || p.Budget().Streams != 2 || p.Budget().Connections != 2 || p.Budget().Pending != 0 {
		t.Fatal(p.Budget())
	}
	first.Close()
	if p.Budget().Streams != 1 || p.Budget().Idle != 1 {
		t.Fatal("logical stream retained", p.Budget())
	}
	replacement := acquire(t, p)
	time.Sleep(120 * time.Millisecond)
	if err = replacement.Call(t.Context(), "batch", 101, nil); err != nil {
		t.Fatal(err)
	}
	if dials.Load() != 2 {
		t.Fatal("late timer closed a new peer")
	}
	replacement.Close()
	other.Close()
	deadline := time.Now().Add(2 * time.Second)
	for (closed.Load() != 2 || p.Budget().Connections != 0) && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if closed.Load() != 2 || dials.Load() != 2 || p.Budget().Streams != 0 || p.Budget().Pending != 0 || p.Budget().Bytes != 0 {
		t.Fatal(p.Budget())
	}
	t.Logf("201 frames, %d handshakes, %d peer closes, %d application bytes", p.Budget().Handshakes, closed.Load(), p.Budget().Written)
}

func TestCloseDetachesOnlyItsPendingStream(t *testing.T) {
	entered := make(chan struct{})
	p, _ := testPool(t, func(ws *websocket.Conn) {
		var f frame
		if wsjson.Read(t.Context(), ws, &f) != nil {
			return
		}
		close(entered)
		if wsjson.Read(t.Context(), ws, &f) != nil {
			return
		}
		_ = wsjson.Write(t.Context(), ws, reply{Type: "ack", ID: f.ID, Seq: f.Seq})
		_, _, _ = ws.Read(t.Context())
	})
	a, b := acquire(t, p), acquire(t, p)
	result := make(chan error, 1)
	go func() { result <- a.Call(t.Context(), "batch", "blocked", nil) }()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("not sent")
	}
	a.Close()
	if err := <-result; !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if err := b.Call(t.Context(), "batch", "next", nil); err != nil {
		t.Fatal(err)
	}
	if p.Budget().Streams != 1 || p.Budget().Pending != 0 || p.Budget().Bytes != 0 {
		t.Fatal(p.Budget())
	}
}

func TestStreamAndByteBudget(t *testing.T) {
	p, _ := testPool(t, func(ws *websocket.Conn) { _, _, _ = ws.Read(t.Context()) })
	for range maxConcurrent {
		acquire(t, p)
	}
	if _, err := p.Acquire("target", "scope", rand.Text(), 1); !errors.Is(err, ErrBusy) {
		t.Fatal(err)
	}
	if p.Budget().Rejected != 1 || p.Budget().Connections != 0 {
		t.Fatal(p.Budget())
	}
}
