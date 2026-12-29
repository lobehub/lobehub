package devicegateway

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// connect opens a connection of the laptop the way its programs do.
func (f *fixture) connect(t *testing.T, channel, connection string) (*websocket.Conn, uint64) {
	t.Helper()
	path := "/ws?userId=alice&deviceId=laptop&platform=test"
	if channel != "" {
		path += "&channel=" + channel
	}
	if connection != "" {
		path += "&connectionId=" + connection
	}
	ws := f.dial(t, path, "")
	if err := send(f.ctx, ws, envelope{Type: "auth", TokenType: "jwt", Token: f.ticket(t, owner, "")}); err != nil {
		t.Fatal(err)
	}
	return ws, uint64(f.read(t, ws, "auth_success")["sessionEpoch"].(float64))
}

func (f *fixture) alive(t *testing.T, ws *websocket.Conn) {
	t.Helper()
	if err := send(f.ctx, ws, envelope{Type: "heartbeat"}); err != nil {
		t.Fatal(err)
	}
	f.read(t, ws, "heartbeat_ack")
}

func (f *fixture) chosen(t *testing.T, epoch uint64) {
	t.Helper()
	if info, err := f.Lookup(f.ctx, owner); err != nil || !info.Online || info.SessionEpoch != epoch {
		t.Fatalf("chose %d, want %d: %v", info.SessionEpoch, epoch, err)
	}
}

func replaced(f *fixture, ws *websocket.Conn) bool {
	_, _, err := ws.Read(f.ctx)
	return err != nil && strings.Contains(err.Error(), "Replaced by new connection")
}

func TestProgramsOfOneDeviceStayConnected(t *testing.T) {
	for _, order := range [][2]string{{"cli", "desktop"}, {"desktop", "cli"}} {
		t.Run(order[0]+" first", func(t *testing.T) {
			f := start(t, setup(t, nil))
			sockets, epochs := map[string]*websocket.Conn{}, map[string]uint64{}
			for _, channel := range order {
				sockets[channel], epochs[channel] = f.connect(t, channel, "of-"+channel)
			}
			f.alive(t, sockets["cli"])
			f.alive(t, sockets["desktop"])
			f.chosen(t, epochs["cli"])

			// Only the program that left is gone.
			sockets["cli"].CloseNow()
			within(t, func() bool {
				info, err := f.Lookup(f.ctx, owner)
				return err == nil && info.SessionEpoch == epochs["desktop"]
			})
			f.alive(t, sockets["desktop"])
		})
	}
}

// A call that only some programs can run goes to one of them, and to no other.
func TestACallIsForSomePrograms(t *testing.T) {
	f := start(t, setup(t, nil))
	asked := func(want uint64, kinds ...string) {
		t.Helper()
		if info, err := f.Lookup(f.ctx, owner, kinds...); err != nil || info.Online != (want > 0) || info.SessionEpoch != want {
			t.Errorf("%v: %+v, want %d: %v", kinds, info, want, err)
		}
	}
	_, unnamed := f.connect(t, "something", "one")
	asked(unnamed)
	asked(0, "desktop")
	_, cli := f.connect(t, "cli", "two")
	asked(cli)
	asked(0, "desktop")
	_, desktop := f.connect(t, "desktop-dev", "three")
	asked(cli)
	asked(cli, "desktop", "cli")
	asked(desktop, "desktop")
	asked(0, "phone")
}

func TestTheLatestOfEqualProgramsIsChosen(t *testing.T) {
	f := start(t, setup(t, nil))
	first, _ := f.connect(t, "cli", "one")
	_, latest := f.connect(t, "cli", "two")
	f.connect(t, "something", "three")
	f.alive(t, first)
	f.chosen(t, latest)
}

func TestAProgramReplacesItsOwnConnection(t *testing.T) {
	for name, connection := range map[string]string{"named": "install", "unnamed": "", "named like the device": "laptop"} {
		t.Run(name, func(t *testing.T) {
			f := start(t, setup(t, nil))
			other, _ := f.connect(t, "desktop", "another")
			first, _ := f.connect(t, "cli", connection)
			_, next := f.connect(t, "cli", strings.Replace(connection, "laptop", "", 1))
			if !replaced(f, first) {
				t.Fatal("the first connection survived")
			}
			f.alive(t, other)
			f.chosen(t, next)
		})
	}
}

// A call belongs to the connection that got it, whatever connects afterwards.
func TestACallStaysWithItsConnection(t *testing.T) {
	f := start(t, setup(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	desktop, epoch := f.connect(t, "desktop", "app")
	r := Request{Target: owner, OperationID: "op", ActionID: "act", DispatchID: "disp", ToolCallID: "tool", SessionEpoch: epoch, ToolName: "query", Identifier: "local", Arguments: json.RawMessage(`{}`), DeadlineMS: soon()}
	done := make(chan Result, 1)
	go func() { result, _ := f.Dispatch(f.ctx, r); done <- result }()
	f.read(t, desktop, "tool_call_request")

	_, cli := f.connect(t, "cli", "install")
	f.chosen(t, cli)
	stop := r
	stop.SessionEpoch = 0
	go func() { _, _ = f.Cancel(f.ctx, stop) }()
	f.read(t, desktop, "tool_call_cancel")
	if err := send(f.ctx, desktop, envelope{Type: "tool_call_response", RequestID: r.DispatchID, Result: json.RawMessage(`{"content":"done","success":true}`)}); err != nil {
		t.Fatal(err)
	}
	f.alive(t, desktop)
	if result, err := f.Probe(f.ctx, stop); err != nil || result.Status != "completed" {
		t.Fatal(result, err)
	}
	<-done
}

func soon() int64 { return time.Now().Add(time.Minute).UnixMilli() }

func within(t *testing.T, done func() bool) {
	t.Helper()
	for range 100 {
		if done() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("did not happen in time")
}

// Another program knows nothing about a call and could only say so.
func TestOnlyTheConnectionOfACallIsAskedAboutIt(t *testing.T) {
	f := start(t, setup(t, nil))
	install := link{ID: "install", Channel: "cli"}
	first, err := f.register(owner, nil, "", nil, install)
	if err != nil {
		t.Fatal(err)
	}
	r := Request{Target: owner, OperationID: "op", ActionID: "act", DispatchID: "disp", ToolCallID: "tool", SessionEpoch: first.SessionEpoch, ToolName: "query", Identifier: "local", Arguments: json.RawMessage(`{}`), DeadlineMS: soon()}
	if result, err := f.Dispatch(f.ctx, r); err != nil || result.Status != "pending" {
		t.Fatal(result, err)
	}
	for l, want := range map[link]int{{ID: "app", Channel: "desktop"}: 0, install: 1} {
		s, err := f.register(owner, nil, "", nil, l)
		if err != nil {
			t.Fatal(err)
		}
		if calls, err := f.unresolved(s); err != nil || len(calls) != want {
			t.Fatalf("%s is asked about %d calls: %v", l.Channel, len(calls), err)
		}
	}
}
