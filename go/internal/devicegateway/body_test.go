package devicegateway

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// slow sends a request whose body does not come.
func (f *fixture) slow(t *testing.T, path, token string, epoch uint64) net.Conn {
	t.Helper()
	u, err := url.Parse(f.BaseURL)
	if err != nil {
		t.Fatal(err)
	}
	conn, err := net.Dial("tcp", u.Host)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	fmt.Fprintf(conn, "POST %s HTTP/1.1\r\nHost: %s\r\nAuthorization: Bearer %s\r\nX-Session-Epoch: %d\r\nContent-Length: 500\r\n\r\n{", path, u.Host, token, epoch)
	return conn
}

// refused says whether the gateway has no place for the request.
func refused(t *testing.T, conn net.Conn) bool {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
	res, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		return false
	}
	res.Body.Close()
	if res.StatusCode != http.StatusServiceUnavailable || res.Header.Get("Retry-After") == "" {
		t.Fatal(res.Status, res.Header)
	}
	return true
}

func (f *fixture) native(t *testing.T) (token string, epoch uint64) {
	t.Helper()
	var s struct {
		SessionID    string `json:"sessionId"`
		SessionEpoch uint64 `json:"sessionEpoch"`
	}
	raw := f.request(t, "/agent-runtime/v1/devices/laptop/sessions", f.ticket(t, owner, ""), 0, `{"version":1}`, 201)
	if err := json.Unmarshal(raw, &s); err != nil {
		t.Fatal(err)
	}
	return s.SessionID, s.SessionEpoch
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); !ok(); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal(what)
		}
	}
}

// A ticket serves for many requests, so what one may hold open is bounded before
// its body is read. The devices that connect share one bound, however they do.
func TestDevicesThatDoNotSendTheirSessionAreBounded(t *testing.T) {
	f := start(t, setup(t, nil))
	const path = "/agent-runtime/v1/devices/laptop/sessions"
	ticket := f.ticket(t, owner, "")
	f.handshakes.waiting.Add(maxWaiting - 2)
	held := []net.Conn{f.slow(t, path, ticket, 0), f.slow(t, path, ticket, 0)}
	eventually(t, "the requests are not counted", func() bool { return f.handshakes.waiting.Load() == maxWaiting })
	if !refused(t, f.slow(t, path, ticket, 0)) {
		t.Fatal("one more request was let in")
	}
	ws, res, err := websocket.Dial(f.ctx, f.BaseURL+"/ws?deviceId=laptop&userId=alice", nil)
	if err == nil {
		ws.CloseNow()
	}
	if res == nil || res.StatusCode != http.StatusServiceUnavailable {
		t.Fatal("a socket got around the bound", res, err)
	}
	for _, conn := range held {
		conn.Close()
	}
	eventually(t, "a place was not given back", func() bool { return f.handshakes.waiting.Load() == maxWaiting-2 })
	for range 3 {
		f.native(t)
	}
	f.request(t, path, "bad", 0, `{"version":1}`, 401)
	f.request(t, path, ticket, 0, `{"version":2}`, 400)
	eventually(t, "a place was not given back", func() bool { return f.handshakes.waiting.Load() == maxWaiting-2 })
}

// The bound holds on every way that takes a body, also at the replica that only
// hands the request on.
func TestRequestsThatDoNotSendTheirBodyAreBounded(t *testing.T) {
	const pty = `{"method":"readTerminal","params":{"id":"pty_1_x","cursor":0}}`
	for _, mode := range []string{"alone", "forwarded"} {
		t.Run(mode, func(t *testing.T) {
			var f, home *fixture
			if mode == "alone" {
				f = start(t, setup(t, nil))
				home = f
			} else {
				f, home = pair(t, nil)
			}
			// Terminals are with the device that has a socket, sessions with the native one.
			ws, _ := home.device(t)
			paths := map[string]func() (string, uint64){
				ptyPath:          func() (string, uint64) { return f.ptyTicket(t, owner, owner.UserID, "", pty), 0 },
				"/api/exec/open": func() (string, uint64) { return f.ticket(t, owner, "write"), 0 },
			}
			check := func(path string, credential func() (string, uint64)) {
				t.Helper()
				token, epoch := credential()
				f.requests.waiting.Store(maxWaiting - 1)
				held := f.slow(t, path, token, epoch)
				eventually(t, path+" is not counted", func() bool { return f.requests.waiting.Load() == maxWaiting })
				if !refused(t, f.slow(t, path, token, epoch)) {
					t.Fatal(path, "let one more in")
				}
				held.Close()
				eventually(t, path+" did not give its place back", func() bool { return f.requests.waiting.Load() == maxWaiting-1 })
				f.requests.waiting.Store(0)
			}
			for path, credential := range paths {
				check(path, credential)
			}
			ws.CloseNow()
			token, epoch := home.native(t)
			for _, name := range []string{"progress", "receipt"} {
				check("/agent-runtime/v1/devices/laptop/"+name, func() (string, uint64) { return token, epoch })
			}
			// Nobody waits for the body of a heartbeat.
			f.requests.waiting.Store(maxWaiting)
			req, _ := http.NewRequestWithContext(f.ctx, "POST", f.BaseURL+"/agent-runtime/v1/devices/laptop/heartbeat", nil)
			req.Header = http.Header{"Authorization": {"Bearer " + token}, "X-Session-Epoch": {fmt.Sprint(epoch)}}
			res, err := http.DefaultClient.Do(req)
			if err != nil || res.StatusCode != 204 {
				t.Fatal(res, err)
			}
			res.Body.Close()
			// Neither do devices that connect take the place of a result, nor do
			// other services have to wait behind either.
			f.requests.waiting.Store(0)
			f.handshakes.waiting.Store(maxWaiting)
			f.request(t, "/agent-runtime/v1/devices/laptop/progress", token, epoch, `{}`, 400)
			f.requests.waiting.Store(maxWaiting)
			f.request(t, OnlinePath, f.cfg.ReceiptToken, 0, `{"userId":"alice"}`, 200)
		})
	}
}
