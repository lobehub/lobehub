package devicetool

import (
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestShellWordsWithManySpaces(t *testing.T) {
	const spaces = 32 << 10
	command := "cat" + strings.Repeat(" ", spaces/2) + "\u3000\u00a0" + strings.Repeat("\t", spaces/2) + "a.md\n ls"
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	words, ok := shellWords(command)
	runtime.ReadMemStats(&after)
	if !ok || !slices.Equal(words, []string{"cat", "a.md", ";", "ls"}) {
		t.Errorf("%q", words)
	}
	// The spaces used to be copied for each of them.
	if used := after.TotalAlloc - before.TotalAlloc; used > 1<<20 {
		t.Errorf("%d MiB were allocated for %d KiB", used>>20, len(command)>>10)
	}
}
