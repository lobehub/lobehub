package devicetool

import (
	"fmt"
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/agentruntime"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// clicks has a model click until the run stops it, and returns how often it
// clicked before it got a reminder and before the run stopped.
func clicks(t *testing.T, x func(click int) int) (reminded, stopped int) {
	var guard *js.Object
	messages := []any{js.Obj("id", "u", "role", "user", "content", "Press the button")}
	for click := range 30 {
		at := x(click)
		argv := []any{"invoke", "input.clickPoint", fmt.Sprint(at), "224"}
		tool := js.Obj("id", fmt.Sprint("c", click), "identifier", computerUse, "apiName", "runCommand", "arguments", string(js.Stringify(js.Obj("argv", argv))))
		limits := agentruntime.LimitCalls([]any{tool}, nil, guard, messages, false)
		if limits.Stop != "" {
			return reminded, click
		}
		guard = limits.Guard
		content := string(js.Stringify(js.Obj("argv", argv, "ok", true, "result", js.Obj("requested_point", js.Obj("x", at, "y", 224)), "run_id", fmt.Sprint("run_", click))))
		out := js.AsObject(runCall(t, js.Obj(
			"api", "runCommand", "arguments", tool.Get("arguments"), "device", js.Obj("id", "d1"), "identifier", computerUse,
			"manifest", js.Obj("api", []any{js.Obj("name", "runCommand")}), "reply", js.Obj("body", js.Obj("content", content, "success", true)), "scope", js.Obj("agentId", "a1", "topicId", "t1"),
		)))
		result := js.AsObject(out.Get("result"))
		messages = append(messages, js.Obj("id", fmt.Sprint("m", click), "role", "tool", "tool_call_id", tool.Get("id"), "plugin", tool, "content", result.Get("content"), "pluginState", result.Get("state")))
		if reminder := agentruntime.RepeatGuardReminder(guard, messages); reminder != nil && reminded == 0 {
			if text := string(js.Stringify(reminder)); !strings.Contains(text, pointHint) {
				t.Errorf("the reminder does not say what to do: %s", text)
			}
			reminded = click + 1
		}
	}
	return reminded, 0
}

// Each click has other numbers, and the device names a new run each time.
func TestClicksAtOnePlaceStop(t *testing.T) {
	if reminded, stopped := clicks(t, func(click int) int { return 418 + click }); reminded != 3 || stopped != 21 {
		t.Errorf("reminded after %d clicks and stopped after %d", reminded, stopped)
	}
	if reminded, stopped := clicks(t, func(click int) int { return 40 * click }); reminded != 0 || stopped != 0 {
		t.Errorf("clicks at other places: reminded after %d and stopped after %d", reminded, stopped)
	}
}
