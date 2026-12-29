package observe

import (
	"math"
	"os"
	"strconv"
	"strings"
	"sync"
	"unicode/utf16"
)

// rate is the share of runs whose lines are written. LobeHub Server reads the
// same variable and picks the same runs.
var rate = sync.OnceValue(func() float64 { return parseRate(os.Getenv("AGENT_RUNTIME_LOG_SAMPLE_RATE")) })

func parseRate(text string) float64 {
	if strings.TrimSpace(text) == "" {
		return 1
	}
	n, err := strconv.ParseFloat(strings.TrimSpace(text), 64)
	if err != nil || math.IsNaN(n) || math.IsInf(n, 0) {
		return 1
	}
	return min(1, max(0, n))
}

// Sampled reports whether the lines of a run are written. A run has all of
// them or none. Warnings and errors are always written.
func Sampled(operation string) bool { return sampled(operation, rate()) }

func sampled(operation string, rate float64) bool {
	return rate >= 1 || rate > 0 && unitHash(operation) < rate
}

// Rate is the attribute that tells how many runs a line stands for.
func Rate() []any {
	if r := rate(); r < 1 {
		return []any{"sampleRate", r}
	}
	return nil
}

// unitHash is the function of the same name in stepLog.ts.
func unitHash(id string) float64 {
	hash := uint32(0x811c9dc5)
	for _, unit := range utf16.Encode([]rune(id)) {
		hash = (hash ^ uint32(unit)) * 0x01000193
	}
	hash = (hash ^ hash>>16) * 0x85ebca6b
	hash = (hash ^ hash>>13) * 0xc2b2ae35
	hash ^= hash >> 16
	return float64(hash) / (1 << 32)
}
