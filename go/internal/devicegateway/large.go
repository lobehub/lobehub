package devicegateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"

	"github.com/coder/websocket"
)

// skipLimit ends a connection that sends one message without end.
const skipLimit = 8 * maxWire

var replyID = regexp.MustCompile(`"requestId":"([^"\\]{1,256})"`)

// readMessage reads what a device sends. A message that is too large is not
// kept, but the call it answers learns of that at once instead of waiting for
// its deadline.
func readMessage(ctx context.Context, ws *websocket.Conn, m *envelope) error {
	_, r, err := ws.Reader(ctx)
	if err != nil {
		return err
	}
	raw, err := io.ReadAll(io.LimitReader(r, maxWire+1))
	if err != nil {
		return err
	}
	if len(raw) <= maxWire {
		return json.Unmarshal(raw, m)
	}
	// The ID is beside the result, in front of it or behind it.
	const edge = 1024
	last := &tail{keep: edge}
	if n, err := io.Copy(last, io.LimitReader(r, skipLimit)); err != nil || n == skipLimit {
		_ = ws.Close(websocket.StatusMessageTooBig, "message too large")
		return errors.Join(errors.New("message too large"), err)
	}
	for _, part := range [][]byte{raw[:edge], append(raw[len(raw)-edge:], last.kept...)} {
		if id := replyID.FindSubmatch(part); id != nil {
			// An ID that names no call changes nothing.
			*m = envelope{Type: "tool_call_response", RequestID: string(id[1]), Result: tooLarge}
			return nil
		}
	}
	return errors.New("message too large")
}

var tooLarge = func() json.RawMessage {
	text := fmt.Sprintf("The device ran this tool call, but its result is larger than the %d MiB that can be sent, so the result was dropped. Do not repeat a call that changes something. Ask for less, for example a part of the file or a smaller picture.", maxWire>>20)
	raw, _ := json.Marshal(map[string]any{"content": text, "error": map[string]string{"code": "DEVICE_RESULT_TOO_LARGE", "message": text}, "success": false})
	return raw
}()

// tail keeps the end of what is written to it.
type tail struct {
	keep int
	kept []byte
}

func (t *tail) Write(p []byte) (int, error) {
	t.kept = append(t.kept, p[max(0, len(p)-t.keep):]...)
	t.kept = append(t.kept[:0], t.kept[max(0, len(t.kept)-t.keep):]...)
	return len(p), nil
}
