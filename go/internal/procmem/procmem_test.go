package procmem

import (
	"os"
	"path/filepath"
	"testing"
)

func TestTheWorkingSetLeavesIdleFilesOut(t *testing.T) {
	for name, c := range map[string]struct {
		current, stat string
		want          int64
		fails         bool
	}{
		"files":         {"1000\n", "anon 600\ninactive_anon 5\ninactive_file 300\nactive_file 100\n", 700, false},
		"more than all": {"100\n", "inactive_file 300\n", 0, false},
		"no such line":  {"100\n", "anon 1\n", 0, true},
		"no number":     {"max\n", "inactive_file 300\n", 0, true},
	} {
		dir := t.TempDir()
		for file, text := range map[string]string{"memory.current": c.current, "memory.stat": c.stat} {
			if err := os.WriteFile(filepath.Join(dir, file), []byte(text), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		got, err := workingSet(dir)
		if (err != nil) != c.fails || !c.fails && got != c.want {
			t.Errorf("%s: %d, %v", name, got, err)
		}
	}
	if _, err := workingSet(t.TempDir()); err == nil {
		t.Error("a control group without files has a size")
	}
}

func TestMemoryIsUsedEverywhere(t *testing.T) {
	if used := Used(); used < 1<<20 || used > 1<<40 {
		t.Fatal(used)
	}
}
