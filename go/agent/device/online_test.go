package device

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// connectAs connects one program of a device, and says which session it got.
func (f *fixture) connectAs(t *testing.T, target Target, query, capabilities string) (*websocket.Conn, uint64) {
	t.Helper()
	q := url.Values{"deviceId": {target.DeviceID}, "platform": {"darwin"}}
	if target.WorkspaceID != "" {
		q.Set("workspaceId", target.WorkspaceID)
	} else {
		q.Set("userId", target.UserID)
	}
	ws := f.dial(t, "/ws?"+q.Encode()+query, "")
	if err := send(f.ctx, ws, envelope{Type: "auth", TokenType: "jwt", Token: f.ticket(t, target, ""), Capabilities: json.RawMessage(capabilities)}); err != nil {
		t.Fatal(err)
	}
	return ws, uint64(f.read(t, ws, "auth_success")["sessionEpoch"].(float64))
}

// presence asks as LobeHub Server does.
func (f *fixture) presence(t *testing.T, header http.Header, body string) (int, string) {
	t.Helper()
	req, err := http.NewRequestWithContext(f.ctx, "POST", f.BaseURL+"/internal/v1/devices/presence", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header = header
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, string(raw)
}

func (f *fixture) server() http.Header {
	return http.Header{"Authorization": {"Bearer " + f.cfg.ReceiptToken}}
}

func ask(user, workspace string, ids ...string) string {
	raw, _ := json.Marshal(map[string]any{"userId": user, "workspaceId": workspace, "deviceIds": ids})
	return string(raw)
}

// listed returns the IDs of the devices that are listed.
func (f *fixture) listed(t *testing.T, body string) []string {
	t.Helper()
	status, raw := f.presence(t, f.server(), body)
	var out struct{ Devices []struct{ DeviceID string } }
	if status != 200 || json.Unmarshal([]byte(raw), &out) != nil || out.Devices == nil {
		t.Fatal(status, raw)
	}
	ids := []string{}
	for _, d := range out.Devices {
		ids = append(ids, d.DeviceID)
	}
	return ids
}

func TestPresenceIsForLobeHubServerOnly(t *testing.T) {
	cfg := setup(t, nil)
	cfg.AllowedOrigins = []string{"https://app.example"}
	f := start(t, cfg)
	f.connectAs(t, owner, "", "{}")
	for name, header := range map[string]http.Header{
		"nobody":          {},
		"a stranger":      {"Authorization": {"Bearer " + secret()}},
		"a worker":        {"Authorization": {"Bearer " + f.cfg.ServiceToken}},
		"a device":        {"Authorization": {"Bearer " + f.ticket(t, owner, "")}},
		"a web page":      {"Authorization": {"Bearer " + f.cfg.ReceiptToken}, "Origin": {"https://elsewhere.example"}},
		"an allowed page": {"Authorization": {"Bearer " + f.cfg.ReceiptToken}, "Origin": {"https://app.example"}},
		"half a header":   {"Authorization": {f.cfg.ReceiptToken}},
	} {
		if status, body := f.presence(t, header, ask("alice", "", "laptop")); status != 401 && status != 403 || strings.Contains(body, "laptop") {
			t.Error(name, status, body)
		}
	}
}

func TestPresenceOfOneDevice(t *testing.T) {
	f := start(t, setup(t, nil))
	_, epoch := f.connectAs(t, owner, "", `{"loopMcpV1":true,"token":"private","home":"/Users/alice"}`)
	status, raw := f.presence(t, f.server(), ask("alice", "", "laptop", "phone"))
	want := fmt.Sprintf(`{"devices":[{"deviceId":"laptop","authority":"go","routeVersion":1,"sessionEpoch":%d,"platform":"darwin","capabilities":{"loopMcpV1":true}}]}`, epoch)
	if status != 200 || strings.TrimSpace(raw) != want {
		t.Fatal(status, raw)
	}
}

func TestPresenceTakesAtMost64Devices(t *testing.T) {
	f := start(t, setup(t, nil))
	f.connectAs(t, owner, "", "{}")
	ids := []string{"laptop"}
	for i := range 63 {
		ids = append(ids, fmt.Sprint("absent-", i))
	}
	if got := f.listed(t, ask("alice", "", ids...)); !reflect.DeepEqual(got, []string{"laptop"}) {
		t.Fatal(got)
	}
	if got := f.listed(t, ask("alice", "")); len(got) != 0 {
		t.Fatal("a list of nothing names devices", got)
	}
	for name, body := range map[string]string{
		"65 devices":    ask("alice", "", append(ids, "one-more")...),
		"one twice":     ask("alice", "", "laptop", "laptop"),
		"no user":       ask("", "", "laptop"),
		"no device ID":  ask("alice", "", ""),
		"a broken ID":   ask("alice", "", "lap top"),
		"a broken user": ask("ali ce", ""),
		"no JSON":       "laptop",
		"a huge body":   ask("alice", "", strings.Repeat("x", 1<<20)),
	} {
		if status, raw := f.presence(t, f.server(), body); status != 400 {
			t.Error(name, status, raw)
		}
	}
}

func TestPresenceKeepsUsersAndWorkspacesApart(t *testing.T) {
	f := start(t, setup(t, nil))
	f.connectAs(t, owner, "", "{}")
	f.connectAs(t, Target{UserID: "alice", WorkspaceID: "team", DeviceID: "studio"}, "", "{}")
	for _, tc := range []struct {
		user, workspace string
		want            []string
	}{
		{"alice", "", []string{"laptop"}},
		{"alice", "team", []string{"studio"}},
		{"alice", "other-team", []string{}},
		{"bob", "", []string{}},
		// LobeHub Server names who enrolled the device, also for a colleague.
		{"bob", "team", []string{}},
	} {
		if got := f.listed(t, ask(tc.user, tc.workspace, "laptop", "studio")); !reflect.DeepEqual(got, tc.want) {
			t.Error(tc.user, tc.workspace, got)
		}
	}
}

func TestPresenceEndsWithTheLastConnection(t *testing.T) {
	f := start(t, setup(t, nil))
	cli, _ := f.connectAs(t, owner, "&connectionId=1&channel=cli", "{}")
	desktop, _ := f.connectAs(t, owner, "&connectionId=2&channel=desktop", "{}")
	gone := func(ws *websocket.Conn, left int) {
		t.Helper()
		_ = ws.Close(websocket.StatusNormalClosure, "")
		for f.Stats().Devices != uint64(left) {
			if f.ctx.Err() != nil {
				t.Fatal("the connection never ended")
			}
			time.Sleep(5 * time.Millisecond)
		}
	}
	gone(cli, 1)
	if got := f.listed(t, ask("alice", "", "laptop")); len(got) != 1 {
		t.Fatal("the desktop app is still there", got)
	}
	gone(desktop, 0)
	if got := f.listed(t, ask("alice", "", "laptop")); len(got) != 0 {
		t.Fatal(got)
	}
}

// silentRedis passes everything on until it is told to stop answering.
func silentRedis(t *testing.T, endpoint string) (string, *atomic.Bool) {
	t.Helper()
	u, err := url.Parse(endpoint)
	if err != nil {
		t.Fatal(err)
	}
	upstream := u.Host
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	silent := &atomic.Bool{}
	pass := func(to, from net.Conn) {
		defer to.Close()
		buf := make([]byte, 32<<10)
		for {
			n, err := from.Read(buf)
			if err != nil {
				return
			}
			if silent.Load() {
				continue
			}
			if _, err := to.Write(buf[:n]); err != nil {
				return
			}
		}
	}
	go func() {
		for {
			in, err := l.Accept()
			if err != nil {
				return
			}
			out, err := net.Dial("tcp", upstream)
			if err != nil {
				in.Close()
				continue
			}
			go pass(out, in)
			go pass(in, out)
		}
	}()
	u.Host = l.Addr().String()
	return u.String(), silent
}

// LobeHub Server waits 3.5 seconds. It must learn that nobody knows, instead of
// being told that all devices are gone.
func TestPresenceWithoutRedis(t *testing.T) {
	cfg := setup(t, nil)
	var silent *atomic.Bool
	cfg.CheckpointRedisURL, silent = silentRedis(t, cfg.CheckpointRedisURL)
	f := start(t, cfg)
	// More than are looked up at once: they must not add up.
	var ids []string
	for i := range 12 {
		ids = append(ids, fmt.Sprint("laptop-", i))
		f.connectAs(t, Target{UserID: "alice", DeviceID: ids[i]}, "", "{}")
	}
	if got := f.listed(t, ask("alice", "", ids...)); len(got) != len(ids) {
		t.Fatal(got)
	}
	silent.Store(true)
	began := time.Now()
	status, raw := f.presence(t, f.server(), ask("alice", "", ids...))
	if took := time.Since(began); status != 503 || took > presenceTimeout+2*time.Second {
		t.Fatal(status, raw, took)
	}
}
