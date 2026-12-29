package contextengine

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/agent/js"
)

// A time zone nobody knows leaves the dates empty in the instructions of an
// activated tool. The other placeholders are still filled.
func TestActivatedInstructionsWithoutATimeZone(t *testing.T) {
	manifest := func(id string) object {
		return js.Obj("identifier", id, "systemRole", "{{locale}} on {{date}}.", "api", []any{js.Obj("name", "run")})
	}
	input := js.Obj(
		"model", "m", "provider", "openai", "userTimezone", "Local", "systemRole", "Be brief.", "enableAgentMode", true, "messages", []any{js.Obj("id", "1", "role", "user", "content", "hi")},
		"toolsConfig", js.Obj("tools", []any{activator, "late"}, "manifests", []any{manifest(activator), manifest("late")}),
	)
	env := Env{Now: time.UnixMilli(1767323045000), LiteralMark: func() string { return "0123456789abcdef01234567" }}
	run := Activations{Steps: []any{js.Obj("id", "late", "afterToolCallId", "call")}, InitialToolIDs: []any{activator}}
	out, err := ToolActivationContext(context.Background(), input, env, run, []any{
		js.Obj("role", "system", "content", "Be brief."), js.Obj("role", "tool", "tool_call_id", "call"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := string(js.Stringify(out.Get("additions"))); !strings.Contains(got, "en-US on .") {
		t.Errorf("%s", got)
	}
}
