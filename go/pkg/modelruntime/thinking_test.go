package modelruntime

import (
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

// The cases are those of LobeHub's resolveThinkingConfig.test.ts.
func TestClaudeGetsTheThinkingItAccepts(t *testing.T) {
	budget := func(tokens float64) *js.Object { return js.Obj("budget_tokens", tokens, "type", "enabled") }
	off := js.Obj("type", "disabled")
	const shown = `{"type":"adaptive","display":"summarized"}`
	for _, c := range []struct {
		model, upstream string
		thinking        *js.Object
		want            string
	}{
		{"claude-opus-4-7", "", budget(1024), shown},
		{"claude-opus-4-8", "", budget(1024), shown},
		{"global.anthropic.claude-opus-4-8", "", budget(1024), shown},
		{"claude-opus-5", "", budget(1024), shown},
		{"claude-sonnet-5", "", budget(1024), shown},
		{"claude-haiku-5-5", "", budget(1024), shown},
		{"claude-fable-5-2", "", budget(1024), shown},
		{"claude-opus-4-6", "global.anthropic.claude-opus-4-8", budget(1024), `{"type":"adaptive"}`},
		{"claude-opus-4-6", "", budget(2048), `{"budget_tokens":2048,"type":"enabled"}`},
		{"claude-sonnet-4-6", "", budget(2048), `{"budget_tokens":2048,"type":"enabled"}`},
		{"claude-haiku-4-5", "", budget(2048), `{"budget_tokens":2048,"type":"enabled"}`},
		{"claude-opus-4-5", "", budget(2048), `{"budget_tokens":2048,"type":"enabled"}`},
		{"claude-fable-5-2", "", nil, shown},
		{"claude-opus-4-8", "", nil, `null`},
		{"claude-fable-5-2", "", off, `null`},
		{"claude-sonnet-5", "claude-sonnet-5-5", off, `null`},
		{"claude-sonnet-5", "", off, `{"type":"disabled"}`},
	} {
		var got any
		if thinking := resolveClaudeThinking(c.thinking, 64_000.0, c.model, c.upstream); thinking != nil {
			got = thinking
		}
		if sent := string(js.Stringify(got)); sent != c.want {
			t.Errorf("%s sent as %q with %s gets %s, want %s", c.model, c.upstream, js.Stringify(c.thinking), sent, c.want)
		}
	}
}
