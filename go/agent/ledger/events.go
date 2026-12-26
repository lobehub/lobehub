package ledger

import (
	"context"
	"time"
)

// Event is the oldest unconfirmed event of a turn.
type Event struct {
	Turn string
	Body []byte
	// Tries counts the deliveries, including this one.
	Tries int
	l     *Ledger
}

// NextEvent takes an event for delivery. Another worker takes it again when
// this one neither confirms nor delays it within the limit.
func (l *Ledger) NextEvent(ctx context.Context, limit time.Duration) (*Event, error) {
	ready, err := l.due(ctx, "outbox", 8)
	if err != nil {
		return nil, err
	}
	for _, c := range ready {
		status, r, err := l.run(ctx, eventScript, c.turn, "take", limit.Milliseconds())
		if err != nil {
			return nil, err
		}
		if status == "ok" {
			return &Event{Turn: c.turn, Body: []byte(text(r[0])), Tries: int(number(r[1])), l: l}, nil
		}
	}
	return nil, nil
}

// Confirm removes the event. The last one of a finished turn removes the turn.
func (e *Event) Confirm(ctx context.Context) error {
	_, _, err := e.l.run(ctx, eventScript, e.Turn, "ack", e.Body)
	return err
}

func (e *Event) Delay(ctx context.Context, wait time.Duration) error {
	_, _, err := e.l.run(ctx, eventScript, e.Turn, "retry", wait.Milliseconds())
	return err
}

// Later delays the event and lets the ones behind it go first.
func (e *Event) Later(ctx context.Context, wait time.Duration) error {
	_, _, err := e.l.run(ctx, eventScript, e.Turn, "later", wait.Milliseconds(), e.Body)
	return err
}
