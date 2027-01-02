package engine

import (
	"strings"
	"testing"

	"github.com/lobehub/lobehub/go/pkg/js"
)

func TestWithRepeatGuardReminder(t *testing.T) {
	guard := js.Obj(
		"counts", js.Obj(),
		"noopStreaks", js.Obj(
			`["board","update"]`, js.Obj("count", float64(3), "hint", "Already up to date.", "uninterrupted", float64(3)),
		),
	)
	messages := []any{
		js.Obj("id", "cg-1", "role", "compressedGroup"),
	}

	t.Run("attaches virtual_tail reminder when soft threshold is reached", func(t *testing.T) {
		tr := &turn{}
		tr.Guard = guard
		input := js.Obj()
		if !tr.withRepeatGuardReminder(input, messages, false) {
			t.Fatalf("expected reminder to be attached")
		}
		added := list(input.Get("additionalContexts"))
		if len(added) != 1 {
			t.Fatalf("got %d additionalContexts, want 1", len(added))
		}
		frag := obj(added[0])
		if frag.Get("placement") != "virtual_tail" {
			t.Fatalf("got placement %v, want virtual_tail", frag.Get("placement"))
		}
		if obj(frag.Get("wrapper")).Get("tag") != "repeat_guard_reminder" {
			t.Fatalf("got tag %v, want repeat_guard_reminder", obj(frag.Get("wrapper")).Get("tag"))
		}
		text, _ := obj(frag.Get("content")).Get("text").(string)
		if !strings.Contains(text, "[Repeated no-op]") || !strings.Contains(text, "Already up to date.") {
			t.Fatalf("unexpected reminder text: %q", text)
		}
	})

	t.Run("skips reminder on summary or forced finish turns", func(t *testing.T) {
		tr := &turn{}
		tr.Guard = guard
		inputSummary := js.Obj()
		if tr.withRepeatGuardReminder(inputSummary, messages, true) {
			t.Fatalf("expected no reminder on summary turn")
		}
		if len(list(inputSummary.Get("additionalContexts"))) != 0 {
			t.Fatalf("unexpected additionalContexts on summary turn")
		}

		trForced := &turn{}
		trForced.Forced = "max_steps"
		trForced.Guard = guard
		inputForced := js.Obj()
		if trForced.withRepeatGuardReminder(inputForced, messages, false) {
			t.Fatalf("expected no reminder on forced finish turn")
		}
	})
}
