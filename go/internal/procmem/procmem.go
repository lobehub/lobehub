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

// unknown is the limit when nothing sets one.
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

// Limit is what the process should stay below: GOMEMLIMIT, or 2 GiB when that is
// not set and the container has no limit either. It is never more than five
// sixths of what the container may take, where the kernel would kill it.
func Limit() int64 { return bounded(debug.SetMemoryLimit(-1), root) }

// Bound makes Go collect garbage in time for Limit, and returns it. Go does not
// look at the limit of the container by itself.
func Bound() int64 {
	limit := Limit()
	debug.SetMemoryLimit(limit)
	return limit
}

// bounded takes math.MaxInt64 for no limit, as Go does.
func bounded(asked int64, dir string) int64 {
	if most, found := containerLimit(dir); found {
		// The rest is for what Go does not count, and for growth between two looks.
		return min(asked, most/6*5)
	}
	if asked == math.MaxInt64 {
		return unknown
	}
	return asked
}

// containerLimit reads both versions of control groups.
func containerLimit(dir string) (int64, bool) {
	for _, file := range []string{"memory.max", "memory/memory.limit_in_bytes"} {
		raw, err := os.ReadFile(filepath.Join(dir, file))
		if err != nil {
			continue
		}
		// Version 2 says "max" without a limit, version 1 a number close to the largest.
		limit, err := strconv.ParseInt(string(bytes.TrimSpace(raw)), 10, 64)
		return limit, err == nil && limit < 1<<60
	}
	return 0, false
}

// Collect gives back what Go holds and does not need.
func Collect() { debug.FreeOSMemory() }
