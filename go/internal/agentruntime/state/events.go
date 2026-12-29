package state

import (
	"context"
	"math/rand/v2"
	"time"

	"github.com/lobehub/lobehub/go/internal/agenda"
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
	ready, err := l.book.Due(ctx, "outbox", 64)
	if err != nil {
		return nil, err
	}
	// Workers that all began with the oldest one would race for each event.
	rand.Shuffle(len(ready), func(i, j int) { ready[i], ready[j] = ready[j], ready[i] })
	var idle []agenda.Seen
	defer func() { l.correct(ctx, idle) }()
	for _, one := range ready {
		status, r, err := l.try(ctx, eventScript, one.Member, "take", limit.Milliseconds())
		if err != nil {
			return nil, err
		}
		switch status {
		case "ok":
			return &Event{Turn: one.Member, Body: []byte(text(r[0])), Tries: int(number(r[1])), l: l}, nil
		case "over":
			l.over(ctx, one.Member, text(r[0]) == "1")
		case "busy":
			idle = append(idle, l.seen("outbox", one))
		}
	}
	return nil, nil
}

// Confirm removes the event. The last one of a finished turn removes the turn.
func (e *Event) Confirm(ctx context.Context) error {
	status, r, err := e.l.try(ctx, eventScript, e.Turn, "ack", e.Body)
	if err == nil && status == "over" {
		e.l.over(ctx, e.Turn, text(r[0]) == "1")
	}
	return err
}

func (e *Event) Delay(ctx context.Context, wait time.Duration) error {
	_, _, err := e.l.try(ctx, eventScript, e.Turn, "retry", wait.Milliseconds())
	return err
}

// Later delays the event and lets the ones behind it go first.
func (e *Event) Later(ctx context.Context, wait time.Duration) error {
	_, _, err := e.l.try(ctx, eventScript, e.Turn, "later", wait.Milliseconds(), e.Body)
	return err
}
