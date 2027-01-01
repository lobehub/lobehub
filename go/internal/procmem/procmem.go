// Package procmem tells how much memory this process takes, in the number that
// Kubernetes goes by.
package procmem

import (
	"bytes"
	"errors"
	"math"
	"os"
	"path/filepath"
	"runtime/debug"
	"runtime/metrics"
	"strconv"
)

// root is where a container finds its own control group.
const root = "/sys/fs/cgroup"

// unknown stands for the limit when nothing sets one.
const unknown = 2 << 30

// Used is the working set of the container: what it takes without the files that
// the kernel can drop. An autoscaler sees the same number, and so does the
// kubelet when a node runs out. Outside of a container, and with version 1 of
// control groups, it is what Go holds.
func Used() int64 {
	if used, err := workingSet(root); err == nil {
		return used
	}
	return held()
}

func workingSet(dir string) (int64, error) {
	raw, err := os.ReadFile(filepath.Join(dir, "memory.current"))
	if err != nil {
		return 0, err
	}
	current, err := strconv.ParseInt(string(bytes.TrimSpace(raw)), 10, 64)
	if err != nil {
		return 0, err
	}
	if raw, err = os.ReadFile(filepath.Join(dir, "memory.stat")); err != nil {
		return 0, err
	}
	for line := range bytes.Lines(raw) {
		if value, found := bytes.CutPrefix(line, []byte("inactive_file ")); found {
			idle, err := strconv.ParseInt(string(bytes.TrimSpace(value)), 10, 64)
			return max(0, current-idle), err
		}
	}
	return 0, errors.New("memory.stat has no inactive_file")
}

func held() int64 {
	samples := []metrics.Sample{{Name: "/memory/classes/total:bytes"}, {Name: "/memory/classes/heap/released:bytes"}}
	metrics.Read(samples)
	return int64(samples[0].Value.Uint64() - samples[1].Value.Uint64())
}

// Limit is GOMEMLIMIT, or 2 GiB when that is not set.
func Limit() int64 {
	if limit := debug.SetMemoryLimit(-1); limit != math.MaxInt64 {
		return limit
	}
	return unknown
}

// Collect gives back what Go holds and does not need.
func Collect() { debug.FreeOSMemory() }
