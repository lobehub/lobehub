package contextengine

import (
	"testing"
	"time"
)

// Settings can have a zone in any case. A zone that nobody knows keeps its whole
// text as it is.
func TestPlaceholdersInAnyZone(t *testing.T) {
	text := "{{date}}, {{hour}} in {{timezone}} with {{model}}"
	for zone, want := range map[string]string{
		"Asia/Singapore":   "Friday, January 2, 2026, 07 in Asia/Singapore with m",
		"asia/singapore":   "Friday, January 2, 2026, 07 in asia/singapore with m",
		"AMERICA/NEW_YORK": "Thursday, January 1, 2026, 18 in AMERICA/NEW_YORK with m",
		"+09:00":           "Friday, January 2, 2026, 08 in +09:00 with m",
		"Mars/Base":        text,
		"Local":            text,
		"Factory":          text,
	} {
		v := &variables{model: "m", timezone: zone, now: time.Date(2026, 1, 1, 23, 0, 0, 0, time.UTC), valid: true}
		if got := v.fill(text); got != want {
			t.Errorf("%s: %s", zone, got)
		}
	}
}
