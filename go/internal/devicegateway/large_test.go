package devicegateway

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// The previous gateway took messages of up to 32 MiB from a device.
func TestLargeResult(t *testing.T) {
	f := start(t, setup(t, nil))
	ws, r := f.device(t)
	done := make(chan Result, 1)
	go func() { result, _ := f.Dispatch(f.ctx, r); done <- result }()
	f.read(t, ws, "tool_call_request")
	picture := strings.Repeat("x", 20<<20)
	if err := ws.Write(f.ctx, websocket.MessageText, []byte(`{"requestId":"disp","result":{"content":"`+picture+`","success":true},"type":"tool_call_response"}`)); err != nil {
		t.Fatal(err)
	}
	var got struct{ Content string }
	if result := <-done; result.Status != "completed" || json.Unmarshal(result.Result, &got) != nil || got.Content != picture {
		t.Fatal(result.Status, len(result.Result))
	}
}

func TestTooLargeResult(t *testing.T) {
	huge := `{"content":"` + strings.Repeat("x", 33<<20) + `","success":true}`
	for name, message := range map[string]string{
		"id first": `{"requestId":"disp","result":` + huge + `,"type":"tool_call_response"}`,
		"id last":  `{"type":"tool_call_response","result":` + huge + `,"requestId":"disp"}`,
	} {
		t.Run(name, func(t *testing.T) {
			f := start(t, setup(t, nil))
			ws, r := f.device(t)
			done := make(chan Result, 1)
			go func() { result, _ := f.Dispatch(f.ctx, r); done <- result }()
			f.read(t, ws, "tool_call_request")
			before := time.Now()
			if err := ws.Write(f.ctx, websocket.MessageText, []byte(message)); err != nil {
				t.Fatal(err)
			}
			if result := <-done; result.Status != "completed" || !strings.Contains(string(result.Result), "DEVICE_RESULT_TOO_LARGE") {
				t.Fatal(result.Status, len(result.Result))
			}
			if took := time.Since(before); took > 20*time.Second {
				t.Error("took", took)
			}
			// The device stays connected.
			if err := send(f.ctx, ws, map[string]string{"type": "heartbeat"}); err != nil {
				t.Fatal(err)
			}
			f.read(t, ws, "heartbeat_ack")
		})
	}
}
