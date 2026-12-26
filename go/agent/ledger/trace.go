package ledger

import "github.com/lobehub/lobehub/go/agent/durable"

// Trace is what a change adds to the trace of its turn. It is saved with the
// change, in keys of its own that outlive the turn: the trace package moves
// them to object storage. Without room it is dropped and the change is saved
// all the same.
type Trace struct {
	// About describes the turn. The first one counts.
	About []byte
	Items []TraceItem
	// Gap is set when something could not be recorded.
	Gap bool
	// End says how the turn ended. It counts once the outcome is committed.
	End []byte
}

// TraceItem is a part of one step.
type TraceItem struct {
	// Step counts from 0.
	Step int
	// Last closes the step.
	Last bool
	Body []byte
}

// TraceKeys are the keys of a trace: its record, the queue of its items, and
// for the partition the counters and the sets of turns whose trace is due for
// an upload, expires, goes on, has ended, and is due for its final write. The
// head of the turn comes last.
func TraceKeys(deployment, turn string) []string {
	own := durable.Prefix(deployment, durable.Partition(turn)) + "trace:" + digest(turn)
	keys := append([]string{own, own + ":queue"}, TraceIndex(deployment, durable.Partition(turn))...)
	return append(keys, durable.Prefix(deployment, durable.Partition(turn))+"run:"+digest(turn)+":head")
}

// TraceIndex are the keys that the traces of a partition share, in the order of
// TraceKeys.
func TraceIndex(deployment string, partition int) []string {
	prefix := durable.Prefix(deployment, partition) + "traces:"
	return []string{prefix + "stats", prefix + "due", prefix + "expiry", prefix + "open", prefix + "ended", prefix + "final"}
}

// FixedKeys are all keys of a deployment that neither expire nor go with a turn
// or a call. Each holds a few numbers. Everything else in Redis belongs to work
// that goes on, or has a lifetime.
func FixedKeys(deployment string) []string {
	keys := make([]string, durable.Partitions)
	for i := range keys {
		// How much the traces of the partition take, and how often one had a gap.
		keys[i] = TraceIndex(deployment, i)[0]
	}
	return keys
}

func (t *Trace) args() []any {
	if t == nil {
		return []any{0}
	}
	args := []any{3 + 3*len(t.Items), t.About, t.Gap, t.End}
	for _, item := range t.Items {
		args = append(args, item.Step, item.Last, item.Body)
	}
	return args
}
