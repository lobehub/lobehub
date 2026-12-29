package bridge

import (
	"context"
	"crypto/rand"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

func TestSlowUpgradeDoesNotPinCancelledStream(t *testing.T) {
	started, allow := make(chan struct{}), make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer ws.CloseNow()
		close(started)
		<-allow
		if wsjson.Write(t.Context(), ws, map[string]any{"type": "hello", "protocol": 1, "role": "agent", "routeVersion": 2, "maxFrameBytes": 4096, "windowBytes": 8192}) != nil {
			return
		}
		var f frame
		if wsjson.Read(t.Context(), ws, &f) != nil {
			return
		}
		_ = wsjson.Write(t.Context(), ws, reply{Type: "ack", ID: f.ID, Seq: f.Seq})
		_, _, _ = ws.Read(t.Context())
	}))
	defer server.Close()
	p, err := New(Config{URL: strings.Replace(server.URL, "http", "ws", 1), Role: "agent", Version: 2, Token: rand.Text() + rand.Text()})
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	a, b := acquire(t, p), acquire(t, p)
	original := make(chan error, 1)
	go func() { original <- a.Call(t.Context(), "batch", 1, nil) }()
	select {
	case <-started:
	case <-time.After(time.Second):
		close(allow)
		t.Fatal("no dial")
	}
	expired := make(chan error, 1)
	go func() {
		ctx, cancel := context.WithTimeout(t.Context(), 30*time.Millisecond)
		defer cancel()
		expired <- b.Call(ctx, "batch", 2, nil)
	}()
	select {
	case err := <-expired:
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Error("deadline", err)
		}
	case <-time.After(500 * time.Millisecond):
		t.Error("deadline ignored behind another stream's handshake")
	}
	close(allow)
	if err := <-original; err != nil {
		t.Fatal(err)
	}
	if p.Budget().Handshakes != 1 || p.Budget().Pending != 0 {
		t.Fatal(p.Budget())
	}
}

func TestOnePendingCallPerStream(t *testing.T) {
	entered := make(chan struct{})
	p, _ := testPool(t, func(ws *websocket.Conn) {
		var f frame
		if wsjson.Read(t.Context(), ws, &f) != nil {
			return
		}
		close(entered)
		_, _, _ = ws.Read(t.Context())
	})
	s := acquire(t, p)
	pending := make(chan error, 1)
	go func() { pending <- s.Call(t.Context(), "batch", 1, nil) }()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("no send")
	}
	extra := make(chan error, 1)
	go func() { extra <- s.Call(t.Context(), "batch", 2, nil) }()
	select {
	case err := <-extra:
		if !errors.Is(err, ErrBusy) {
			t.Error("unbounded in-flight stream", err)
		}
	case <-time.After(500 * time.Millisecond):
		t.Error("second call queued behind a slow reply")
	}
	s.Close()
	if err := <-pending; !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if p.Budget().Pending != 0 || p.Budget().Bytes != 0 || p.Budget().Rejected != 1 {
		t.Fatal(p.Budget())
	}
}

func TestUnsupportedHandshakeAndRecoveryCapability(t *testing.T) {
	for _, upgrade := range []bool{false, true} {
		t.Run(map[bool]string{false: "unsupported", true: "no_probe"}[upgrade], func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.Header.Get("Upgrade") == "" {
					t.Error("unexpected fallback")
					w.WriteHeader(400)
					return
				}
				if !upgrade {
					w.WriteHeader(http.StatusUpgradeRequired)
					return
				}
				ws, err := websocket.Accept(w, r, nil)
				if err != nil {
					return
				}
				defer ws.CloseNow()
				if wsjson.Write(t.Context(), ws, map[string]any{"type": "hello", "protocol": 1, "role": "device", "routeVersion": 2, "maxFrameBytes": 4096, "windowBytes": 8192, "capabilities": []string{"lookup", "dispatch"}}) != nil {
					return
				}
				if _, _, err := ws.Read(t.Context()); err == nil {
					t.Error("business payload escaped before capability negotiation")
				}
			}))
			defer server.Close()
			p, err := New(Config{URL: strings.Replace(server.URL, "http", "ws", 1), Role: "device", Version: 2, Token: rand.Text() + rand.Text()})
			if err != nil {
				t.Fatal(err)
			}
			defer p.Close()
			s := acquire(t, p)
			if err := s.Call(t.Context(), "dispatch", testAction{ID: "d", Input: "private"}, nil); !errors.Is(err, ErrProtocol) {
				t.Fatal(err)
			}
			if b := p.Budget(); b.Dials != 1 || b.Reconnects != 0 || b.Sent != 0 || b.Written != 0 || (upgrade && (b.FrameCapacity != 4096 || b.WindowCapacity != 8192 || b.Declined != 1)) {
				t.Fatal(b)
			}
			s.Close()
			if !upgrade && p.Budget().Idle != 0 {
				t.Fatal("retained rejected peer")
			}
		})
	}
}
