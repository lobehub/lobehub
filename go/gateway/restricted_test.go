package gateway

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/coder/websocket"
	"github.com/golang-jwt/jwt/v5"
)

func (s *testServer) scopedSocket(t *testing.T, user, scope, op string) *websocket.Conn {
	t.Helper()
	c := userClaims{RegisteredClaims: validClaims(user), Scope: scope, OperationID: op}
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, c).SignedString([]byte(s.cfg.JWTSecret))
	if err != nil {
		t.Fatal(err)
	}
	ws, _, err := websocket.Dial(t.Context(), s.url+browserPath+"?token="+token, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ws.CloseNow() })
	read(t, ws, "ready")
	return ws
}

func TestVisitorProjectionBindsSubjectAndOperation(t *testing.T) {
	s := newTestServer(t)
	init := Init{OperationID: "op1", UserID: "visitor", Scope: "visitor", StreamID: "s1", Epoch: 1}
	// Even an ordinary ticket for the same user cannot observe a share turn.
	unscoped := s.dial(t, "visitor")
	p := s.publisher(t, init)
	for _, other := range []*websocket.Conn{unscoped, s.scopedSocket(t, "other", "visitor", "op1"), s.scopedSocket(t, "visitor", "workspace", "op1")} {
		write(t, other, request{Type: "subscribe", OperationID: "op1"})
		read(t, other, "subscribe_failed")
	}
	visitor := s.scopedSocket(t, "visitor", "visitor", "op1")
	write(t, visitor, request{Type: "subscribe", OperationID: "op1"})
	read(t, visitor, "resume_complete")
	// What the owner sees of a turn is not for a visitor.
	if p.Publish(t.Context(), "e0", json.RawMessage(`{"operationId":"op1","type":"loop_view","data":{"scope":"owner","turn":"op1","generation":1,"epoch":1,"viewSeq":1,"eventId":"e0","baseRev":3,"entity":"op1","entityVersion":1,"kind":"turn.updated","payload":{"status":"running"}}}`)) == nil {
		t.Fatal("accepted a view of the owner")
	}
	p = s.publisher(t, init)
	raw := json.RawMessage(`{"operationId":"op1","type":"loop_view","secret":"private","data":{"scope":"visitor","turn":"op1","generation":1,"epoch":1,"viewSeq":1,"eventId":"e1","baseRev":3,"entity":"private","entityVersion":1,"kind":"turn.updated","payload":{"status":"running","extra":"private"}}}`)
	publish(t, p, "e1", raw)
	verify := func(ws *websocket.Conn) {
		f := read(t, ws, "agent_event")
		b, _ := json.Marshal(f)
		if strings.Contains(string(b), "private") || !strings.Contains(string(b), "running") {
			t.Fatal("unsafe projection", string(b))
		}
	}
	verify(visitor)
	later := s.scopedSocket(t, "visitor", "visitor", "op1")
	write(t, later, request{Type: "subscribe", OperationID: "op1"})
	verify(later)
	read(t, later, "resume_complete")
	if err := p.End(t.Context(), "end", json.RawMessage(`{"type":"agent_runtime_end","operationId":"op1","data":{"reason":"done","secret":"private"}}`)); err != nil {
		t.Fatal(err)
	}
	for _, socket := range []*websocket.Conn{later, visitor} {
		terminal, _ := json.Marshal(read(t, socket, "agent_event"))
		if strings.Contains(string(terminal), "private") {
			t.Fatal("terminal leaked")
		}
		read(t, socket, "session_complete")
	}
}

func TestWorkspaceProjectionDoesNotContainOwnerEvents(t *testing.T) {
	s := newTestServer(t)
	p := s.publisher(t, s.init)
	publish(t, p, "chunk", event("stream_chunk", "private"))
	publish(t, p, "e1", json.RawMessage(`{"operationId":"op1","type":"loop_view","data":{"scope":"workspace","turn":"op1","generation":1,"epoch":1,"viewSeq":1,"eventId":"e1","baseRev":2,"entity":"private","entityVersion":1,"kind":"history.committed","payload":{"historyRev":3,"args":"private"}}}`))
	ws := s.scopedSocket(t, "reader", "workspace", "op1")
	write(t, ws, request{Type: "subscribe", OperationID: "op1"})
	f, _ := json.Marshal(read(t, ws, "agent_event"))
	if strings.Contains(string(f), "private") || !strings.Contains(string(f), "historyRev") {
		t.Fatal(string(f))
	}
	read(t, ws, "resume_complete")
}

func TestVisitorSeesTheTurnWithoutWhatItRunsOn(t *testing.T) {
	s := newTestServer(t)
	init := Init{OperationID: "op1", UserID: "visitor", Scope: "visitor", StreamID: "s1", Epoch: 1}
	p := s.publisher(t, init)
	publish(t, p, "start", json.RawMessage(`{"type":"stream_start","operationId":"op1","secret":"private","data":{"attemptId":"a1","assistantMessage":{"id":"m1","role":"assistant","parentId":"u1","createdAt":7,"model":"private","provider":"private"}}}`))
	publish(t, p, "chunk", json.RawMessage(`{"type":"stream_chunk","operationId":"op1","stepIndex":2,"timestamp":5,"data":{"attemptId":"a1","chunkType":"reasoning","reasoning":"hm","usage":"private"}}`))
	publish(t, p, "tool", json.RawMessage(`{"type":"tool_end","operationId":"op1","data":{"result":{"content":"ok","state":[{"totalCost":"private","n":1}]}}}`))
	ws := s.scopedSocket(t, "visitor", "visitor", "op1")
	write(t, ws, request{Type: "subscribe", OperationID: "op1"})
	for _, want := range []string{
		`{"data":{"assistantMessage":{"createdAt":7,"id":"m1","parentId":"u1","role":"assistant"},"attemptId":"a1"},"operationId":"op1","type":"stream_start"}`,
		`{"data":{"attemptId":"a1","chunkType":"reasoning","reasoning":"hm"},"operationId":"op1","stepIndex":2,"timestamp":5,"type":"stream_chunk"}`,
		`{"data":{"result":{"content":"ok","state":[{"n":1}]}},"operationId":"op1","type":"tool_end"}`,
	} {
		got, _ := json.Marshal(read(t, ws, "agent_event")["event"])
		if string(got) != want {
			t.Fatal("wrong visitor event", string(got))
		}
	}
}
