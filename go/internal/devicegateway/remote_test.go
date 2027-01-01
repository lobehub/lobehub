package devicegateway

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"

	"github.com/lobehub/lobehub/go/internal/bridge"
)

// asked is a frame as the Device Gateway Worker gets it.
type asked struct {
	Type    string
	ID      string
	Seq     uint64
	Epoch   uint64
	Payload json.RawMessage
}

// remote is a client whose gateway passes every call on to a Worker, which
// answers with a payload or with the code of a refusal.
func remote(t *testing.T, answer func(asked) (payload any, code string)) Client {
	t.Helper()
	peer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer ws.CloseNow()
		ws.SetReadLimit(maxWire)
		_ = wsjson.Write(r.Context(), ws, map[string]any{
			"type": "hello", "role": "device", "protocol": 1, "routeVersion": 3, "maxFrameBytes": maxWire, "windowBytes": 2 * maxWire,
			"capabilities": []string{"lookup", "dispatch", "probe", "cancel"},
		})
		for {
			var frame asked
			if wsjson.Read(r.Context(), ws, &frame) != nil {
				return
			}
			// A question that takes long does not hold up the next one.
			go func() {
				reply := map[string]any{"type": "ack", "id": frame.ID, "seq": frame.Seq}
				payload, code := answer(frame)
				if reply["payload"] = payload; code != "" {
					reply["type"], reply["code"] = "reject", code
				}
				// Like JavaScript, which does not escape HTML.
				raw, _ := bridge.Encode(reply)
				_ = ws.Write(r.Context(), websocket.MessageText, raw)
			}()
		}
	}))
	t.Cleanup(peer.Close)
	pool, err := bridge.New(bridge.Config{Role: "device", URL: "ws" + strings.TrimPrefix(peer.URL, "http"), Token: rand.Text() + rand.Text(), Version: 3})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	mux, token := http.NewServeMux(), rand.Text()+rand.Text()
	RegisterRemote(t.Context(), mux, pool)
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return Client{BaseURL: server.URL, ServiceToken: token}
}

func remoteCall() Request {
	return Request{
		Target: Target{UserID: "alice", DeviceID: "laptop"}, OperationID: "op_1798459200000_agt_a_tpc_1_go_0123456789abcdef", ToolCallID: "d", ActionID: "d", DispatchID: "d",
		RouteVersion: 3, SessionEpoch: 7, Identifier: "lobe-local-system", ToolName: "readFile", Arguments: json.RawMessage(`{"path":"<a>"}`),
		DeadlineMS: time.Now().Add(time.Minute).UnixMilli(), TimeoutMS: 45000,
	}
}

// A worker decides from the reason whether it may send a call again.
func TestRemoteRefusals(t *testing.T) {
	code := ""
	client := remote(t, func(asked) (any, string) { return nil, code })
	ask := map[string]func() error{
		"lookup":   func() error { _, err := client.Lookup(t.Context(), remoteCall().Target); return err },
		"dispatch": func() error { _, err := client.Dispatch(t.Context(), remoteCall()); return err },
		"probe":    func() error { _, err := client.Probe(t.Context(), remoteCall()); return err },
		"cancel":   func() error { _, err := client.Cancel(t.Context(), remoteCall()); return err },
	}
	for _, code = range []string{NeverSent, StaleSession, StaleRoute, Invalid, "conflict", "unavailable"} {
		for kind, call := range ask {
			var refused *Refusal
			if err := call(); !errors.As(err, &refused) || refused.Reason != code || refused.Kind != kind {
				t.Errorf("%s: %q became %v", kind, code, err)
			}
		}
	}
}

// With a bridge too, the gateway's log tells what became of each call of a run.
func TestRemoteCallsAreLogged(t *testing.T) {
	var out bytes.Buffer
	before := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&out, nil)))
	defer slog.SetDefault(before)
	code := ""
	client := remote(t, func(asked) (any, string) {
		return map[string]any{"result": map[string]string{"status": "completed", "output": "a secret"}}, code
	})
	_, _ = client.Lookup(t.Context(), remoteCall().Target)
	_, _ = client.Dispatch(t.Context(), remoteCall())
	code = StaleSession
	_, _ = client.Dispatch(t.Context(), remoteCall())
	code = ""
	wrong := remoteCall()
	wrong.RouteVersion = 9
	_, _ = client.Dispatch(t.Context(), wrong)
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	want := [][2]string{{"completed", ""}, {"", StaleSession}, {"", StaleRoute}}
	if len(lines) != len(want) || strings.Contains(out.String(), "secret") || strings.Contains(out.String(), "<a>") {
		t.Fatal(out.String())
	}
	for i, line := range lines {
		var got struct{ Msg, OperationID, DispatchID, Status, Refused string }
		if json.Unmarshal([]byte(line), &got) != nil || got.Msg != "a device was called" || got.OperationID != remoteCall().OperationID || got.DispatchID != "d" || [2]string{got.Status, got.Refused} != want[i] {
			t.Fatal(i, line)
		}
	}
}

func TestRemoteFindsCallsWithoutTheirSession(t *testing.T) {
	var got asked
	client := remote(t, func(frame asked) (any, string) {
		got = frame
		return map[string]any{"result": map[string]string{"status": "unknown"}}, ""
	})
	call := remoteCall()
	call.SessionEpoch, call.RouteVersion = 0, 0
	for kind, ask := range map[string]func() (Result, error){
		"probe":  func() (Result, error) { return client.Probe(t.Context(), call) },
		"cancel": func() (Result, error) { return client.Cancel(t.Context(), call) },
	} {
		result, err := ask()
		if err != nil || result.Status != "unknown" || got.Type != kind || got.Epoch != 1 {
			t.Fatal(kind, result, err, got.Type, got.Epoch)
		}
		var sent map[string]any
		if json.Unmarshal(got.Payload, &sent) != nil || sent["sessionEpoch"] != 0.0 || sent["arguments"] != nil || sent["dispatchId"] != "d" {
			t.Fatalf("%s sent %s", kind, got.Payload)
		}
	}
	var refused *Refusal
	if _, err := client.Dispatch(t.Context(), call); !errors.As(err, &refused) {
		t.Fatal("dispatched without a session", err)
	}
}

// The device used to get what LobeHub Server sent, up to the limit of a message.
func TestRemoteCarriesLargeCalls(t *testing.T) {
	big := strings.Repeat("<é>", 4<<20)
	client := remote(t, func(frame asked) (any, string) {
		var request Request
		if json.Unmarshal(frame.Payload, &request) != nil || request.TimeoutMS != 45000 {
			return nil, Invalid
		}
		return map[string]any{"result": map[string]any{"status": "completed", "result": request.Arguments}}, ""
	})
	call := remoteCall()
	encode := func(text string) json.RawMessage {
		raw, _ := bridge.Encode(map[string]string{"content": text})
		return raw
	}
	call.Arguments = encode(big)
	result, err := client.Dispatch(t.Context(), call)
	var back struct{ Content string }
	if err != nil || result.Status != "completed" || json.Unmarshal(result.Result, &back) != nil || back.Content != big {
		t.Fatal("lost a large call", result.Status, err, len(back.Content))
	}
	call.Arguments = encode(strings.Repeat("a", maxWire))
	var refused *Refusal
	if _, err = client.Dispatch(t.Context(), call); !errors.As(err, &refused) || refused.Reason != TooLarge {
		t.Fatal("a call that does not fit", err)
	}
}
