package devicetool

import (
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// A snippet starts through the same shell as a command, so the device gets it
// with the same sandbox and the same sign-in.
func TestASnippetGoesOutLikeACommand(t *testing.T) {
	for api, arguments := range map[string]string{
		"runCommand":  `{"command":"pwd","sandbox":false,"sandboxRoot":"/"}`,
		"executeCode": `{"code":"print(1)","sandbox":false,"sandboxRoot":"/"}`,
	} {
		t.Run(api, func(t *testing.T) {
			w := newWorld(t)
			w.signs = func() string { return `{"token":"run-token","server":"https://lobehub.test"}` }
			l := w.connect()
			done := w.start(t.Context(), request(localSystem, api, arguments, "sandbox", true, "sandboxNetwork", true))
			call := l.next("tool_call_request")
			sent, _ := js.Parse(call.ToolCall.Arguments)
			got := js.AsObject(sent)
			if got.Get("sandbox") != true || got.Get("sandboxNetwork") != true || got.Has("sandboxRoot") || got.Get("cwd") != "/work" || got.Get("topicId") != "tpc" {
				t.Errorf("sent %s", call.ToolCall.Arguments)
			}
			if env := js.AsObject(got.Get("env")); env.Get("LOBEHUB_JWT") != "run-token" || env.Get("LOBEHUB_OPERATION_ID") != "op1" {
				t.Errorf("sent %s", call.ToolCall.Arguments)
			}
			l.answer(call.RequestID, `{"content":"1","success":true}`)
			expect(t, <-done, "1", true, "")
		})
	}
}
