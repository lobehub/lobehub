package state

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/redisdb"
)

type Kind string

const (
	Stop     Kind = "stop"
	Switch   Kind = "switch"
	Steer    Kind = "steer"
	Withdraw Kind = "withdraw"
	Early    Kind = "early"
	Decision Kind = "decision"
	Result   Kind = "result"
	Input    Kind = "input"
	Claiming Kind = "claim"
	// Ready says that a client can run a model call the turn waits with.
	Ready Kind = "ready"
)

type Signal struct {
	Turn, ID string
	Kind     Kind
	// Subject is the steer, entry, action or dispatch the signal is about.
	Subject string
	Body    []byte
	// Meaning tells whether two signals say the same. It is the body unless
	// that holds more, such as the time it was sent.
	Meaning []byte
	// Queued is the length of the public queue, for a steer.
	Queued int
	// Batch names decisions that count together, once Size of them arrived.
	Batch string
	Size  int
	// Client asks for a tool, Grant proves that it got one.
	Client, Grant string
}

type Status string

const (
	Accepted  Status = "ok"
	Duplicate Status = "duplicate"
	Conflict  Status = "conflict"
	Full      Status = "full"
	Closing   Status = "sealed" // the result is being stored, ask again
	Ended     Status = "ended"
	Missing   Status = "missing"
)

type Receipt struct {
	Status Status
	// Seq is the place of the signal, or of the first one with its ID.
	Seq uint64
	// Detail names the conflict, or is the grant of a claimed tool.
	Detail string
}

func (l *Ledger) Signal(ctx context.Context, s Signal) (Receipt, error) {
	proof := s.Grant
	if s.Kind == Claiming {
		proof = s.Client
	}
	// The same decision or result can arrive under another ID.
	if s.Meaning == nil {
		s.Meaning = s.Body
	}
	sum := digest(string(s.Kind) + "\x00" + s.Subject + "\x00" + string(s.Meaning))
	send := func(body []byte, mode string) (string, []any, error) {
		return l.run(ctx, signalScript, s.Turn, s.ID, sum, body, string(s.Kind), s.Subject,
			s.Queued, SteerLimit, proof, random(), s.Batch, s.Size, mode, SteerRoom, len(s.Body))
	}
	status, rest, err := wanted, []any(nil), error(nil)
	if len(s.Body) >= large {
		// Anybody can send again what is refused. So ask before it is stored. From
		// here on the turn takes its objects along, whatever becomes of this one.
		status, rest, err = send(nil, "ask")
	}
	if status == wanted && err == nil {
		status, rest, err = l.store(ctx, s, send)
	}
	if status == string(Accepted) || status == string(Duplicate) {
		l.call(ctx, s.Turn)
	}
	if err != nil {
		// The sender repeats it, and then the lists follow.
		return Receipt{}, err
	}
	r := Receipt{Status: Status(status)}
	switch r.Status {
	case Conflict:
		r.Detail = text(rest[0])
		if len(rest) > 1 {
			r.Seq = uint64(number(rest[1]))
		}
	case Accepted, Duplicate:
		r.Seq = uint64(number(rest[0]))
		if len(rest) > 1 {
			r.Detail = text(rest[1])
		}
	case Full, Closing, Ended, Missing:
	default:
		return Receipt{}, unexpected(status)
	}
	return r, nil
}

// wanted is the answer to the question whether a turn takes a signal.
const wanted = "wanted"

func (l *Ledger) store(ctx context.Context, s Signal, send func(body []byte, mode string) (string, []any, error)) (string, []any, error) {
	to := moved
	if s.Kind == Steer {
		// What nobody took in is part of the last event, which Redis keeps as a
		// whole. So a turn that is stopped can end without the object store.
		to = kept
	}
	body, objects, err := l.pack(ctx, ctx, s.Turn, s.Body, to)
	if err != nil {
		return "", nil, err
	}
	mode := ""
	if objects {
		mode = "objects"
	}
	status, rest, err := send(body, mode)
	if objects && status != string(Accepted) && status != string(Duplicate) {
		l.leftover(ctx, s.Turn)
	}
	return status, rest, err
}

// Watch calls signaled with the ID of every turn that got a signal. Messages
// can be lost. The owner also learns of new signals when it renews its lease.
func (l *Ledger) Watch(ctx context.Context, signaled func(turn string)) {
	sub := l.db.Subscribe(ctx, l.channel())
	defer sub.Close()
	// A read in progress does not end with the context.
	defer context.AfterFunc(ctx, func() { sub.Close() })()
	for {
		msg, err := sub.ReceiveMessage(ctx)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			select {
			case <-ctx.Done():
				return
			case <-time.After(time.Second):
			}
			continue
		}
		signaled(msg.Payload)
	}
}

// Phase is empty for a turn that has no state.
func (l *Ledger) Phase(ctx context.Context, turn string) (Phase, error) { return l.phase(ctx, turn) }

func (l *Ledger) phase(ctx context.Context, turn string) (Phase, error) {
	ctx, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	phase, err := l.db.HGet(ctx, l.key(turn, "head"), "phase").Result()
	if errors.Is(err, redis.Nil) {
		return "", nil
	}
	return Phase(phase), err
}

type Received struct {
	Seq uint64
	// Body is nil when it is gone, or when it could not be read and the turn is to
	// stop.
	Body []byte
}

// pending reads the steers nobody has adopted or withdrawn, oldest first.
func (l *Ledger) pending(ctx context.Context, turn string) ([]Received, error) {
	read, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	states, err := l.db.HVals(read, l.key(turn, "steers")).Result()
	if err != nil {
		return nil, err
	}
	var seqs []uint64
	for _, state := range states {
		if raw, ok := strings.CutPrefix(state, "p"); ok {
			seq, err := strconv.ParseUint(raw, 10, 64)
			if err != nil {
				return nil, errors.New("execution state: invalid steer")
			}
			seqs = append(seqs, seq)
		}
	}
	slices.Sort(seqs)
	return l.bodies(ctx, turn, seqs, false)
}

func (l *Ledger) bodies(ctx context.Context, turn string, seqs []uint64, skip bool) ([]Received, error) {
	if len(seqs) == 0 {
		return nil, nil
	}
	fields := make([]string, len(seqs))
	for i, seq := range seqs {
		fields[i] = "n:" + strconv.FormatUint(seq, 10)
	}
	read, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	values, err := l.db.HMGet(read, l.key(turn, "inbox"), fields...).Result()
	if err != nil {
		return nil, err
	}
	out := make([]Received, 0, len(seqs))
	for i, v := range values {
		// A steer withdrawn since the first read has no text any more.
		if stored, ok := v.(string); ok {
			body, err := l.unpack(ctx, []byte(stored))
			if errors.Is(err, ErrGone) || err != nil && skip {
				l.cfg.Log.Error("a signal cannot be read", observe.OperationID, turn, "signal", seqs[i], "error", err)
				body, err = nil, nil
			}
			if err != nil {
				return nil, err
			}
			out = append(out, Received{Seq: seqs[i], Body: body})
		}
	}
	return out, nil
}

type View struct {
	Phase           string
	Epoch, Accepted uint64
	// Worker has the turn, unless it is empty.
	Worker string
	Steers []Received
	Parts  map[string]string
}

// Inspect reads a turn for somebody who does not own it. nil means that no
// execution state exists.
func (l *Ledger) Inspect(ctx context.Context, turn string, fields ...string) (*View, error) {
	read, cancel := context.WithTimeout(ctx, redisdb.Timeout)
	defer cancel()
	var head, parts *redis.SliceCmd
	_, err := l.db.TxPipelined(read, func(p redis.Pipeliner) error {
		head = p.HMGet(read, l.key(turn, "head"), "phase", "epoch", "accepted", "worker")
		if len(fields) > 0 {
			parts = p.HMGet(read, l.key(turn, "parts"), fields...)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	row := head.Val()
	if row[0] == nil {
		return nil, nil
	}
	v := &View{Phase: text(row[0]), Epoch: uint64(number(row[1])), Accepted: uint64(number(row[2])), Worker: text(row[3]), Parts: map[string]string{}}
	if parts != nil {
		for i, value := range parts.Val() {
			if value == nil {
				continue
			}
			part, err := l.unpack(ctx, []byte(text(value)))
			if err != nil {
				return nil, err
			}
			v.Parts[fields[i]] = string(part)
		}
	}
	v.Steers, err = l.pending(ctx, turn)
	return v, err
}
