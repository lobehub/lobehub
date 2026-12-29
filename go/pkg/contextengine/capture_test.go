package contextengine

import (
	"testing"

	"github.com/lobehub/lobehub/go/agent/js"
)

// An old picture of the screen goes, and says where its file is.
func TestAnOldScreenCaptureIsTrimmed(t *testing.T) {
	const stale = "[screen capture trimmed — the screen may have changed since. Capture again if you need the current screen."
	image := []any{js.Obj("url", "https://files.test/1")}
	file := js.Obj("artifacts", []any{js.Obj("content_type", "image/webp"), js.Obj("file_path", "/tmp/a.webp")})
	for name, tt := range map[string]struct {
		state      *js.Object
		want, rule string
	}{
		"with its file": {js.Obj("images", image, "output", file), stale + " The earlier image is still at /tmp/a.webp.]", "staleScreenCapture"},
		"without":       {js.Obj("images", image), stale + "]", "staleScreenCapture"},
		"no picture":    {js.Obj("output", file), "", ""},
	} {
		message := js.Obj("role", "tool", "content", "{}", "plugin", js.Obj("identifier", "builtin-computer-use", "apiName", "runCommand"), "pluginState", tt.state)
		if got, rule := new(trimReplay).trimResult(message, 0, "{}"); got != tt.want || rule != tt.rule {
			t.Errorf("%s: %q, %q", name, got, rule)
		}
	}
}
