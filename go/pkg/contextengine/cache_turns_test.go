package contextengine

import (
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

func TestRecordedCacheTurn(t *testing.T) {
	step := js.Obj("model", "m", "provider", "anthropic", "metadata", js.Obj("promptCache", js.Obj("requestStartedAt", 0.0, "ttlSeconds", 3600.0)))
	messages := []any{
		js.Obj("role", "assistantGroup", "children", []any{step}, "createdAt", 50.0),
		js.Obj("role", "tool", "createdAt", 3300000.0),
		js.Obj("role", "verify", "content", "  ", "id", "empty", "createdAt", 3350000.0),
		js.Obj("role", "verify", "content", "continue", "id", "q", "createdAt", 3400000.0),
	}
	if window, warm := CacheWindow(messages[:3], nil, "m", "anthropic"); window == nil || *window != 300000 || warm != nil {
		t.Fatal("expected five minutes remaining after the tool, with no trigger time")
	}
	p := params{model: "m", provider: "anthropic", cacheDuration: "1h", messages: messages}
	turns := p.cacheTurns()
	if got := turns["q"]; len(turns) != 1 || got.warm == nil || !got.hour || !*got.warm {
		t.Fatalf("expected a warm continuation, got %+v", turns)
	}
	p.model = "changed"
	if got := p.cacheTurns()["q"]; got.warm == nil || *got.warm {
		t.Fatalf("switched model reused cache: %+v", got)
	}
	p.model = "m"
	step.Set("metadata", js.Obj("promptCache", js.Obj("requestStartedAt", 0.0, "ttlSeconds", 300.0)))
	if got := p.cacheTurns()["q"]; got.warm == nil || *got.warm {
		t.Fatalf("long tool run did not expire cache: %+v", got)
	}
	p.cacheDuration = false
	if turns := p.cacheTurns(); len(turns) != 0 {
		t.Fatalf("disabled cache: %+v", turns)
	}
	p.messages = append(p.messages, js.Obj("role", "assistant", "model", "m", "provider", "anthropic", "metadata", js.Obj("promptCacheEstimate", "1h")))
	if got := p.cacheTurns()["q"]; !got.hour || got.warm == nil || *got.warm {
		t.Fatalf("lost historical estimate: %+v", got)
	}
}

func TestCacheDurationSettings(t *testing.T) {
	const model = "claude-sonnet-4-6"
	for _, provider := range []string{"anthropic", "bedrock", "other"} {
		for _, ttl := range []string{"1h", "5m", "invalid"} {
			row := js.Obj("contextCachingTTL", ttl, "extendParams", []any{"disableContextCaching"})
			facts := js.Obj("cards", []any{}, "model", model, "provider", provider, "userModelRow", row)
			for _, disabled := range []bool{false, true} {
				agent := js.Obj("chatConfig", js.Obj("disableContextCaching", disabled))
				params := ModelParams(js.Obj("agent", agent, "model", model, "provider", provider), facts)
				want := js.Obj()
				if disabled {
					want.Set("enabledContextCaching", false)
				} else if provider != "other" && ttl != "invalid" {
					want.Set("contextCachingTTL", ttl)
				}
				if got := js.Stringify(params.Get("resolvedExtendParams")); string(got) != string(js.Stringify(want)) {
					t.Errorf("%s %s disabled=%t: got %s, want %s", provider, ttl, disabled, got, js.Stringify(want))
				}
			}
		}
	}
}
