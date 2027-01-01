package procmem

import (
	"errors"
	"math"
	"os"
	"path/filepath"
	"runtime/debug"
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

func TestTheContainerBoundsTheLimit(t *testing.T) {
	const gib, none = 1 << 30, math.MaxInt64
	for name, c := range map[string]struct {
		asked int64
		files map[string]string
		want  int64
	}{
		"nothing is set":              {none, nil, 2 * gib},
		"only GOMEMLIMIT":             {3 * gib, nil, 3 * gib},
		"no limit":                    {none, map[string]string{"memory.max": "max\n"}, 2 * gib},
		"a small container":           {none, map[string]string{"memory.max": "1073741824\n"}, gib / 6 * 5},
		"a large container":           {none, map[string]string{"memory.max": "8589934592\n"}, 8 * gib / 6 * 5},
		"GOMEMLIMIT of production":    {3400 << 20, map[string]string{"memory.max": "4294967296\n"}, 3400 << 20},
		"GOMEMLIMIT of a smaller one": {1700 << 20, map[string]string{"memory.max": "2147483648\n"}, 1700 << 20},
		"GOMEMLIMIT is too high":      {3 * gib, map[string]string{"memory.max": "1073741824\n"}, gib / 6 * 5},
		"version 1":                   {none, map[string]string{"memory/memory.limit_in_bytes": "1073741824\n"}, gib / 6 * 5},
		"version 1 without a limit":   {none, map[string]string{"memory/memory.limit_in_bytes": "9223372036854771712\n"}, 2 * gib},
	} {
		dir := t.TempDir()
		for file, text := range c.files {
			path := filepath.Join(dir, file)
			if err := errors.Join(os.MkdirAll(filepath.Dir(path), 0o700), os.WriteFile(path, []byte(text), 0o600)); err != nil {
				t.Fatal(err)
			}
		}
		if got := bounded(c.asked, dir); got != c.want {
			t.Errorf("%s: %d, want %d", name, got, c.want)
		}
	}
}

func TestGoCollectsGarbageWithinTheLimit(t *testing.T) {
	before := debug.SetMemoryLimit(math.MaxInt64)
	defer debug.SetMemoryLimit(before)
	want := Limit()
	if got := Bound(); got != want || debug.SetMemoryLimit(-1) != want || Limit() != want {
		t.Fatalf("%d, and Go has %d, want %d", got, debug.SetMemoryLimit(-1), want)
	}
}

func TestMemoryIsUsedEverywhere(t *testing.T) {
	if used := Used(); used < 1<<20 || used > 1<<40 {
		t.Fatal(used)
	}
}
