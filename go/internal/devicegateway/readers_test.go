package devicegateway

import (
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/coder/websocket"
)

func (f *fixture) reads(t *testing.T, path, ticket string) (*websocket.Conn, int) {
	t.Helper()
	ws, res, err := websocket.Dial(f.ctx, f.BaseURL+path+"?role=reader", &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + ticket}}})
	if err == nil {
		t.Cleanup(func() { ws.CloseNow() })
		return ws, http.StatusSwitchingProtocols
	}
	if res == nil {
		t.Fatal(err)
	}
	if res.StatusCode == http.StatusServiceUnavailable && res.Header.Get("Retry-After") == "" {
		t.Fatal("refused without a time to come back")
	}
	return nil, res.StatusCode
}

func (f *fixture) readersOf(id string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.terminals[id].readers
}

// A read ticket serves for many connections, so a terminal bounds those it has,
// also when another replica hands them on.
func TestReadersOfATerminalAreBounded(t *testing.T) {
	for _, mode := range []string{"alone", "forwarded"} {
		t.Run(mode, func(t *testing.T) {
			var f, home *fixture
			if mode == "alone" {
				f = start(t, setup(t, nil))
				home = f
			} else {
				f, home = pair(t, nil)
			}
			home.device(t)
			var opened struct{ RelayPath, SessionID string }
			if json.Unmarshal(home.request(t, "/api/exec/open", home.ticket(t, owner, "write"), 0, `{"deviceId":"laptop"}`, 200), &opened) != nil {
				t.Fatal("invalid open")
			}
			ticket := f.ticket(t, owner, "read")
			var held []*websocket.Conn
			for range maxReaders {
				ws, status := f.reads(t, opened.RelayPath, ticket)
				if ws == nil {
					t.Fatal("refused with places left", status)
				}
				held = append(held, ws)
			}
			if _, status := f.reads(t, opened.RelayPath, ticket); status != http.StatusServiceUnavailable {
				t.Fatal("one more reader was let in", status)
			}
			held[0].CloseNow()
			eventually(t, "a place was not given back", func() bool { return home.readersOf(opened.SessionID) == maxReaders-1 })
			if ws, status := f.reads(t, opened.RelayPath, ticket); ws == nil {
				t.Fatal("the free place was not given out", status)
			}
		})
	}
}

// Asking the host whether a grant still holds takes a while, which counts too.
func TestReadersThatWaitForTheirGrantAreBounded(t *testing.T) {
	target := Target{UserID: "enroller", DeviceID: "laptop", WorkspaceID: "ws"}
	grant := strings.Repeat("f", 64)
	var slow atomic.Bool
	release := make(chan struct{})
	answer := sync.OnceFunc(func() { close(release) })
	cfg := setup(t, func(w http.ResponseWriter, r *http.Request) {
		if slow.Load() {
			select {
			case <-release:
			case <-r.Context().Done():
			}
			w.WriteHeader(http.StatusForbidden)
			return
		}
		json.NewEncoder(w).Encode(map[string]string{"deviceOwnerId": target.UserID})
	})
	cfg.GrantToken = secret()
	f := start(t, cfg)
	t.Cleanup(answer)
	socket := f.dial(t, "/ws?workspaceId=ws&deviceId=laptop&platform=test", "")
	if err := send(f.ctx, socket, envelope{Type: "auth", TokenType: "jwt", Token: f.ticket(t, target, "")}); err != nil {
		t.Fatal(err)
	}
	f.read(t, socket, "auth_success")
	var opened struct{ RelayPath string }
	if json.Unmarshal(f.request(t, "/api/exec/open", f.workspaceTicket(t, "actor", target, grant, "write"), 0, `{"deviceId":"laptop","workspaceId":"ws"}`, 200), &opened) != nil {
		t.Fatal("invalid open")
	}
	ticket := f.workspaceTicket(t, "actor", target, grant, "read")
	f.mu.Lock()
	f.terminals["tem"].readers = maxReaders - 1
	f.mu.Unlock()
	slow.Store(true)
	waited := make(chan int, 1)
	go func() {
		_, res, err := websocket.Dial(f.ctx, f.BaseURL+opened.RelayPath+"?role=reader", &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + ticket}}})
		if err == nil || res == nil {
			waited <- 0
			return
		}
		waited <- res.StatusCode
	}()
	eventually(t, "a reader that waits is not counted", func() bool { return f.readersOf("tem") == maxReaders })
	if _, status := f.reads(t, opened.RelayPath, ticket); status != http.StatusServiceUnavailable {
		t.Fatal("one more reader was let in", status)
	}
	answer()
	if status := <-waited; status != http.StatusUnauthorized {
		t.Fatal("a refused grant answered", status)
	}
	if n := f.readersOf("tem"); n != maxReaders-1 {
		t.Fatal("a refused reader kept its place", n)
	}
}
