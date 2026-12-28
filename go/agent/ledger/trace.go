package ledger

import (
	"context"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/agent/durable"
	"github.com/lobehub/lobehub/go/agent/keys"
)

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

// TraceKeys are the keys of a trace, its record and the queue of its items. Its
// record says when the turn is due on these lists: "upload" for the next upload,
// "final" for the finished trace, "expiry" for the removal of the recording.
// "open" and "ended" have all recordings, those of turns that go on and those
// that wait for their finished trace.
func TraceKeys(deployment, turn string) []string {
	owner := []string{turn}
	return []string{keys.In(keys.Trace, deployment, owner, "record"), keys.In(keys.Trace, deployment, owner, "queue")}
}

// HeadKey is the record of a turn itself, in the hash slot of its trace.
func HeadKey(deployment, turn string) string {
	return keys.In(keys.Exec, deployment, []string{turn}, "head")
}

// PausedKey exists while the traces that wait for the uploader take too much
// room. Turns record nothing then.
func PausedKey(deployment string) string { return keys.Of(keys.Trace, deployment, "paused") }

func (t *Trace) args(full bool) []any {
	if t == nil {
		return []any{0}
	}
	args := []any{4 + 3*len(t.Items), t.About, t.Gap, t.End, full}
	for _, item := range t.Items {
		args = append(args, item.Step, item.Last, item.Body)
	}
	return args
}

// expectTrace lists a trace before it has a record, so that a record is never
// without a list that leads to it. The time is later than the one of the record,
// which therefore replaces it.
func (l *Ledger) expectTrace(ctx context.Context, turn string) error {
	ctx, cancel := context.WithTimeout(ctx, durable.Timeout)
	defer cancel()
	later := time.Now().Add(time.Minute).UnixMilli()
	return l.db.ZAddNX(ctx, l.book.Key("open"), redis.Z{Score: float64(later), Member: turn}).Err()
}
