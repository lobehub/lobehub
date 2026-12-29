package observe

import (
	"math"
	"testing"
)

// The values are those of unitHash in stepLog.ts, whose test has them too: both
// engines have to pick the same runs.
func TestBothEnginesPickTheSameRuns(t *testing.T) {
	for id, want := range sampleHashes {
		if got := unitHash(id); math.Abs(got-want) > 1e-12 {
			t.Errorf("%q: %v, want %v", id, got, want)
		}
	}
	if !sampled("op", 1) || sampled("op", 0) {
		t.Error("the limits do not hold")
	}
}

func TestRate(t *testing.T) {
	for text, want := range map[string]float64{"": 1, " ": 1, "x": 1, "0": 0, "0.25": 0.25, "7": 1, "-1": 0} {
		if got := parseRate(text); got != want {
			t.Errorf("%q: %v", text, got)
		}
	}
}

var sampleHashes = map[string]float64{
	"op_1":                            0.29591023782268167,
	"op_1767323045000_agt_a_tpc_b_x7": 0.7475269653368741,
	"":                                0.6689221884589642,
	"运行😀":                             0.18249914981424809,
}
