package devicegateway

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestNativeOfferProbeAndReceipt(t *testing.T) {
	f := start(t, setup(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	const base = "/agent-runtime/v1/devices/laptop/"
	create := func() (string, uint64) {
		raw := f.request(t, base+"sessions", f.ticket(t, owner, ""), 0, `{"version":1,"capabilities":{"tools":"abc"}}`, 201)
		var session struct {
			SessionID    string
			SessionEpoch uint64
		}
		if json.Unmarshal(raw, &session) != nil || session.SessionID == "" || session.SessionEpoch < 1 {
			t.Fatal("invalid session")
		}
		return session.SessionID, session.SessionEpoch
	}
	token, epoch := create()
	r := Request{Target: owner, OperationID: "op", ToolCallID: "tc", ActionID: "ac", DispatchID: "disp", SessionEpoch: epoch, ToolName: "run", Arguments: json.RawMessage(`{"body":"never expose this"}`), DeadlineMS: time.Now().Add(time.Minute).UnixMilli()}
	if result, err := f.Dispatch(f.ctx, r); err != nil || result.Status != "pending" {
		t.Fatal(result, err)
	}
	raw := string(f.request(t, base+"tasks?poll=1", token, epoch, "", 200))
	if strings.Contains(raw, "never expose") || !strings.Contains(raw, `"type":"offer"`) {
		t.Fatal(raw)
	}
	f.request(t, base+"progress", token, epoch, `{"actionId":"ac","dispatchId":"disp","progressSeq":2,"progress":"new"}`, 204)
	f.request(t, base+"progress", token, epoch, `{"actionId":"ac","dispatchId":"disp","progressSeq":1,"progress":"old"}`, 204)
	if result, err := f.Probe(f.ctx, r); err != nil || result.Progress != "new" {
		t.Fatal(result, err)
	}
	if result, err := f.Cancel(f.ctx, r); err != nil || result.Status != "pending" {
		t.Fatal(result, err)
	}
	raw = string(f.request(t, base+"tasks?poll=1&after=1", token, epoch, "", 200))
	if !strings.Contains(raw, `"type":"cancel"`) {
		t.Fatal(raw)
	}
	newToken, newEpoch := create()
	f.request(t, base+"heartbeat", token, epoch, `{}`, 401)
	f.request(t, base+"heartbeat", newToken, newEpoch, `{}`, 204)
	raw = string(f.request(t, base+"tasks?poll=1", newToken, newEpoch, "", 200))
	if !strings.Contains(raw, `"type":"probe"`) || strings.Contains(raw, "offer") {
		t.Fatal(raw)
	}
	f.request(t, base+"receipt", newToken, newEpoch, `{"dispatchId":"disp","operationId":"op","toolCallId":"tc","result":{"content":"done","success":true}}`, 200)
	if result, err := f.Probe(f.ctx, r); err != nil || result.Status != "completed" {
		t.Fatal(result, err)
	}
}

// A device that reads one stream after the other gets every task, however many.
func TestATaskStreamNeverRunsFull(t *testing.T) {
	f := start(t, setup(t, nil))
	s, err := f.register(owner, nil, "", nil, link{})
	if err != nil {
		t.Fatal(err)
	}
	var stream io.Closer
	var tasks *json.Decoder
	open := func(after uint64) {
		t.Helper()
		if stream != nil {
			stream.Close()
		}
		req, _ := http.NewRequestWithContext(f.ctx, "GET", fmt.Sprint(f.BaseURL, "/agent-runtime/v1/devices/laptop/tasks?after=", after), nil)
		req.Header.Set("Authorization", "Bearer "+s.id)
		req.Header.Set("X-Session-Epoch", fmt.Sprint(s.SessionEpoch))
		res, err := http.DefaultClient.Do(req)
		if err != nil || res.StatusCode != 200 {
			t.Fatal(res, err)
		}
		stream, tasks = res.Body, json.NewDecoder(res.Body)
	}
	read := func(want uint64) error {
		t.Helper()
		var got task
		err := tasks.Decode(&got)
		if err == nil && got.Seq != want {
			t.Fatalf("got task %d, want %d", got.Seq, want)
		}
		return err
	}
	open(0)
	defer func() { stream.Close() }()
	ended := 0
	for seq := uint64(1); seq <= 3*maxQueue; seq++ {
		if !f.offer(s, Request{DispatchID: fmt.Sprint(seq)}, "offer") {
			t.Fatalf("no room for task %d", seq)
		}
		if read(seq) == nil {
			continue
		}
		// The stream ended. What did not arrive before that comes again.
		ended++
		open(seq - 2)
		for again := seq - 1; again <= seq; again++ {
			if err := read(again); err != nil {
				t.Fatal(again, err)
			}
		}
	}
	if ended == 0 || ended > 6 {
		t.Fatal("streams that ended", ended)
	}
}

// The programs of a device share the index of open calls.
func TestAReconnectFindsItsOwnCallAmongMany(t *testing.T) {
	f := start(t, setup(t, nil))
	call := func(s *session, id string, deadline time.Time) Request {
		t.Helper()
		r := Request{Target: owner, OperationID: "op", ToolCallID: id, ActionID: id, DispatchID: id, SessionEpoch: s.SessionEpoch, ToolName: "run", Arguments: json.RawMessage(`{}`), DeadlineMS: deadline.UnixMilli()}
		if _, fresh, err := f.reserve(s, r); err != nil || !fresh {
			t.Fatal(id, fresh, err)
		}
		return r
	}
	open := func(from link) *session {
		t.Helper()
		s, err := f.register(owner, nil, "", nil, from)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	cli, native := open(link{"install", "cli"}), open(link{})
	for i := range 2*maxQueue + 1 {
		call(cli, fmt.Sprint("cli-", i), time.Now().Add(time.Minute))
	}
	call(native, "native", time.Now().Add(time.Hour))
	if pending, err := f.unresolved(open(link{})); err != nil || len(pending) != 1 || pending[0].DispatchID != "native" {
		t.Fatal(pending, err)
	}
	if pending, err := f.unresolved(open(link{"install", "cli"})); err != nil || len(pending) != maxQueue {
		t.Fatal(len(pending), err)
	}
}

func TestTerminalBinaryIsolationAndReplay(t *testing.T) {
	f := start(t, setup(t, nil))
	ws, _ := f.device(t)
	f.request(t, "/api/exec/open", f.ticket(t, owner, "read"), 0, `{"deviceId":"laptop"}`, 401)
	ticket := f.ticket(t, owner, "write")
	raw := f.request(t, "/api/exec/open", ticket, 0, `{"deviceId":"laptop"}`, 200)
	var client struct{ ClientToken, RelayPath, SessionToken string }
	if json.Unmarshal(raw, &client) != nil {
		t.Fatal("invalid open")
	}
	message := f.read(t, ws, "exec_session_open")
	if message["relayPath"] != client.RelayPath || message["sessionToken"] != client.SessionToken {
		t.Fatal("session mismatch")
	}
	d := f.dial(t, client.RelayPath+"?role=device", message["deviceToken"].(string))
	user := f.dial(t, client.RelayPath+"?role=client", client.ClientToken)
	if duplicate, _, err := websocket.Dial(f.ctx, f.BaseURL+client.RelayPath+"?role=client", &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + client.ClientToken}}}); err == nil {
		duplicate.CloseNow()
		t.Fatal("second writer admitted")
	}
	for _, pair := range [][2]*websocket.Conn{{user, d}, {d, user}} {
		if err := pair[0].Write(f.ctx, websocket.MessageBinary, []byte("frame")); err != nil {
			t.Fatal(err)
		}
		kind, data, err := pair[1].Read(f.ctx)
		if err != nil || kind != websocket.MessageBinary || string(data) != "frame" {
			t.Fatal(err)
		}
	}
	reader := f.dial(t, client.RelayPath+"?role=reader", f.ticket(t, owner, "read"))
	if output := f.read(t, reader, "output"); output["seq"] != float64(1) {
		t.Fatal("replayed input")
	}
	if f.Stats().Terminals != 1 {
		t.Fatal("terminal not active")
	}
	user.CloseNow()
	if _, _, err := d.Read(f.ctx); err == nil {
		t.Fatal("device stream did not close")
	}
	if _, _, err := reader.Read(f.ctx); err == nil {
		t.Fatal("reader remained active")
	}
	for f.Stats().Terminals != 0 {
		time.Sleep(time.Millisecond)
	}
	// The approval behind it can be for this one command.
	f.request(t, "/api/exec/open", ticket, 0, `{"deviceId":"laptop"}`, 401)
	if f.Stats().Terminals != 0 {
		t.Fatal("a used ticket left a terminal")
	}
}

// A device is remembered for longer than any record of its calls, counted from
// its last connection or call.
func TestADeviceIsForgottenAfterAWhile(t *testing.T) {
	if known <= 48*time.Hour {
		t.Fatal("the epoch can start again while a record of an older session exists")
	}
	f := start(t, setup(t, func(w http.ResponseWriter, _ *http.Request) {}))
	_, r := f.device(t)
	k := f.keys(r.Target)
	f.mu.Lock()
	s := f.online.best(r.Target)
	f.mu.Unlock()
	renewed := func(what string, act func()) {
		t.Helper()
		// Those that connected before have no lifetime yet.
		for _, before := range []time.Duration{0, time.Minute} {
			if err := f.db.Persist(f.ctx, k.state()).Err(); err != nil {
				t.Fatal(err)
			}
			if before > 0 {
				f.db.PExpire(f.ctx, k.state(), before)
			}
			act()
			if ttl := f.db.PTTL(f.ctx, k.state()).Val(); ttl < known-time.Minute || ttl > known {
				t.Fatalf("%s leaves %v", what, ttl)
			}
		}
	}
	renewed("a connection that stays", func() {
		if !f.current(s, true) {
			t.Fatal("not current")
		}
	})
	n := 0
	renewed("a call", func() {
		n++
		r.DispatchID, r.ToolCallID = fmt.Sprint("d", n), fmt.Sprint("c", n)
		if _, fresh, err := f.reserve(s, r); err != nil || !fresh {
			t.Fatal(fresh, err)
		}
	})
	renewed("a new connection", func() {
		if _, err := f.sessionEpoch(r.Target, s.link); err != nil {
			t.Fatal(err)
		}
	})
}
