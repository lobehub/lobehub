package devicetool

import (
	"fmt"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/agent/js"
	loopv1 "github.com/lobehub/lobehub/go/gen/lobehub/loop/v1"
)

const (
	captureText  = `{"artifacts":[]}`
	captureState = `{"argv":["invoke",%q],"output":{"artifacts":[{"content_type":"image/webp","file_path":"/tmp/a.webp"},{"content_type":"application/json","file_path":"/tmp/a.json"}]}}`
	lookAtIt     = captureText + "\n\nThe captured image is attached to this result. Look at it directly; do not open its file_path with readFile."
)

func captured(command string, success bool) string {
	return fmt.Sprintf(`{"content":%q,"success":%v,"executionTimeMs":7,"state":`+captureState+`}`, captureText, success, command)
}

// A capture comes back with its picture, which the device uploads as for
// readFile. Without one the result stays and says why.
func TestCapture(t *testing.T) {
	const image = `{"fileId":"f1","mediaType":"image/webp","url":"https://files.test/1"}`
	const kept = "[Image: a.webp] (upload unavailable — no sign-in; the model cannot view this image)"
	for name, one := range map[string]struct {
		read, want string
		hosted     int
		stored     bool
	}{
		"attached":              {`{"content":"[Image: a.webp]","success":true,"state":{"images":[` + image + `]}}`, lookAtIt, 0, true},
		"uploaded by the host":  {fmt.Sprintf(`{"content":%q,"success":true,"state":{"content":%[1]q}}`, kept), lookAtIt, 1, true},
		"not uploaded":          {fmt.Sprintf(`{"content":%q,"success":true,"state":{"content":%[1]q}}`, kept), captureText + "\n\nThe captured image is not attached: " + kept, 1, false},
		"gone":                  {`{"content":"no such file","success":false}`, captureText + "\n\nThe captured image is not attached: no such file", 0, false},
		"refused without words": {`{"success":false}`, captureText + "\n\nThe captured image is not attached.", 0, false},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			if one.stored {
				w.host = func(*loopv1.ExecuteToolRequest) (*loopv1.ToolResult, error) {
					return &loopv1.ToolResult{Content: "[Image: a.webp]", StateJson: `{"images":[` + image + `]}`, Success: true}, nil
				}
			}
			l := w.connect()
			done := w.start(t.Context(), request(computerUse, "runCommand", `{"argv":["invoke","display.capture"]}`))
			l.answer(l.next("tool_call_request").RequestID, captured("display.capture", true))
			read := l.next("tool_call_request")
			if read.ToolCall.Identifier != localSystem || read.ToolCall.APIName != "readFile" || read.ToolCall.Arguments != `{"path":"/tmp/a.webp"}` {
				t.Error(read.ToolCall)
			}
			l.answer(read.RequestID, one.read)
			got := <-done
			expect(t, got, one.want, true, "")
			if len(w.hosted) != one.hosted {
				t.Error(w.hosted)
			}
			state := fmt.Sprintf(captureState, "display.capture")
			if one.stored {
				state = strings.TrimSuffix(state, "}") + `,"images":[` + image + `]}`
			}
			if got.result().GetStateJson() != string(js.Stringify(field(state))) {
				t.Error(got.result().GetStateJson())
			}
			// The time is that of the capture, not of the read.
			if field(got.result().GetMetadataJson(), "deviceExecutionTime") != 7.0 {
				t.Error(got.result().GetMetadataJson())
			}
			w.sent(2)
		})
	}
}

// Other commands leave a picture behind as evidence, which stays a path.
func TestNoCapture(t *testing.T) {
	for name, one := range map[string]struct {
		command string
		success bool
	}{
		"another command": {"window.findText", true},
		"a failed one":    {"display.capture", false},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			l := w.connect()
			done := w.start(t.Context(), request(computerUse, "runCommand", `{}`))
			l.answer(l.next("tool_call_request").RequestID, captured(one.command, one.success))
			if got := (<-done).result(); strings.Contains(got.GetContent(), "captured image") || strings.Contains(got.GetStateJson(), "images") {
				t.Error(got)
			}
			w.sent(1)
		})
	}
}
