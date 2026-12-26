package js

import (
	"bufio"
	"os"
	"testing"
	"time"
)

// The offsets are what Intl reports; see loop/scripts/record-zones.mts. The test
// also fails when Go does not have one of the zones.
func TestZonesLikeIntl(t *testing.T) {
	file, err := os.Open("testdata/zones.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = file.Close() }()
	days := []string{"2005-04-15", "2024-01-15", "2025-04-05", "2026-07-15"}
	n := 0
	for lines := bufio.NewScanner(file); lines.Scan(); n++ {
		line, err := Parse(lines.Text())
		if err != nil {
			t.Fatal(err)
		}
		name := line.([]any)[0].(string)
		offsets, valid := AsArray(line.([]any)[1])
		zone, ok := Zone(name)
		if ok != valid {
			t.Errorf("%q: %v, want %v", name, ok, valid)
			continue
		}
		for i := range offsets {
			day, _ := time.Parse(time.DateOnly, days[i])
			if _, seconds := day.Add(12 * time.Hour).In(zone).Zone(); float64(seconds)/60 != offsets[i] {
				t.Errorf("%q on %s: %d seconds, want %v minutes", name, days[i], seconds, offsets[i])
			}
		}
	}
	if n < 600 {
		t.Errorf("only %d names", n)
	}
}
