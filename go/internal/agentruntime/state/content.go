package state

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/klauspost/compress/zstd"

	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/redisdb"
)

// Objects keeps what is too large for Redis for as long as its turn goes on.
type Objects interface {
	// Put stores an object, unless there is one with this name.
	Put(ctx context.Context, name string, body []byte) error
	// Get fails with ErrGone when there is no such object.
	Get(ctx context.Context, name string) ([]byte, error)
	// Delete removes all objects whose names begin like this.
	Delete(ctx context.Context, prefix string) error
}

// ErrGone means that a part of a turn is lost or damaged for good.
var ErrGone = errors.New("execution state: a part of it is gone")

const (
	// large is the size from which a value is compressed. One that is still as
	// large then goes to the object store. Most turns never write one, and so
	// never wait for that store.
	large = 1 << 20
	// packed is the first byte of what pack made. No JSON and no message that is
	// stored here begins with it.
	packed = 0
	// mostPlain is more than any value has.
	mostPlain = 1 << 30

	putTries = 3
	// storeTime limits one request to the object store.
	storeTime = 45 * time.Second
	// stopCheck is how often a wait for the object store looks whether its turn was
	// stopped.
	stopCheck = 500 * time.Millisecond
	// deleteTime is how long the objects of a turn may take to go.
	deleteTime = 30 * time.Second
)

var (
	packer, _   = zstd.NewWriter(nil, zstd.WithEncoderConcurrency(min(4, runtime.GOMAXPROCS(0))))
	unpacker, _ = zstd.NewReader(nil, zstd.WithDecoderConcurrency(min(4, runtime.GOMAXPROCS(0))), zstd.WithDecoderMaxMemory(mostPlain))
)

// piece is a part of a large value, compressed. A value is packed as the list of
// its pieces, a line break, and those that are not objects.
type piece struct {
	// Sum is the SHA-256 of the piece before it was compressed.
	Sum    string `json:"sum"`
	Size   int    `json:"size"`
	Object string `json:"object,omitempty"`
	Inline int    `json:"inline,omitempty"`
}

// place is where the objects of a turn are.
func (l *Ledger) place(turn string) string {
	return "agent-content/v1/" + redisdb.Escape(l.cfg.Deployment) + "/" + redisdb.Escape(turn) + "/"
}

// store says where a large value goes.
type store int

const (
	// kept values stay in Redis, compressed.
	kept store = iota
	// moved ones go to the object store. When that fails they stay in Redis,
	// because nobody could produce them again.
	moved
	// strict is for those that somebody can send again.
	strict
)

// pack returns what Redis keeps for a value, and whether that names objects. When
// uploads ends before ctx does, the rest stays in Redis.
func (l *Ledger) pack(ctx, uploads context.Context, turn string, value []byte, to store) (stored []byte, objects bool, err error) {
	if len(value) < large && (len(value) == 0 || value[0] != packed) {
		return value, false, nil
	}
	var pieces []piece
	var inline [][]byte
	for _, part := range cut(value) {
		sum := sha256.Sum256(part)
		one := piece{Sum: hex.EncodeToString(sum[:]), Size: len(part)}
		body := packer.EncodeAll(part, nil)
		if to != kept && len(body) >= large && l.cfg.Objects != nil && uploads.Err() == nil {
			name := l.place(turn) + one.Sum + ".zst"
			if err = l.put(uploads, name, body, to == strict); err == nil {
				one.Object = name
			} else if to == strict || ctx.Err() != nil {
				return nil, false, fmt.Errorf("execution state: %w", err)
			}
		}
		if one.Object == "" {
			one.Inline = len(body)
			inline = append(inline, body)
		}
		objects = objects || one.Object != ""
		pieces = append(pieces, one)
	}
	list, err := json.Marshal(pieces)
	if err != nil {
		return nil, false, err
	}
	stored = append(append([]byte{packed}, list...), '\n')
	return append(stored, bytes.Join(inline, nil)...), objects, nil
}

// leftover follows an upload that no state names. The end of the turn removes it,
// unless that was faster than the upload.
func (l *Ledger) leftover(ctx context.Context, turn string) {
	ctx = context.WithoutCancel(ctx)
	phase, err := l.phase(ctx, turn)
	if err == nil && (phase == "" || phase == Finished) {
		err = l.deleteObjects(ctx, turn)
	}
	if err != nil {
		l.cfg.Log.Warn("an upload for a turn that ended may stay until it expires", observe.OperationID, turn, "error", err)
	}
}

func (l *Ledger) put(ctx context.Context, name string, body []byte, once bool) (err error) {
	for try := 1; ; try++ {
		limited, cancel := context.WithTimeout(ctx, storeTime)
		err = l.cfg.Objects.Put(limited, name, body)
		cancel()
		if err == nil || once || try == putTries {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Duration(try) * 200 * time.Millisecond):
		}
	}
}

// outside reports whether a value needs the object store, or is damaged.
func outside(stored string) bool {
	if stored == "" || stored[0] != packed {
		return false
	}
	list, _, _ := strings.Cut(stored[1:], "\n")
	var pieces []piece
	return json.Unmarshal([]byte(list), &pieces) != nil || slices.ContainsFunc(pieces, func(one piece) bool { return one.Object != "" })
}

// unpack returns the value that was given to pack.
func (l *Ledger) unpack(ctx context.Context, stored []byte) ([]byte, error) {
	if len(stored) == 0 || stored[0] != packed {
		return stored, nil
	}
	list, inline, ok := bytes.Cut(stored[1:], []byte{'\n'})
	var pieces []piece
	if err := json.Unmarshal(list, &pieces); err != nil || !ok {
		return nil, ErrGone
	}
	size := 0
	for _, one := range pieces {
		if one.Size < 0 || one.Inline < 0 || one.Size > mostPlain {
			return nil, ErrGone
		}
		size += one.Size
	}
	if size > mostPlain {
		return nil, ErrGone
	}
	value := make([]byte, 0, size)
	for _, one := range pieces {
		body := inline
		if one.Object != "" {
			if l.cfg.Objects == nil {
				return nil, errors.New("execution state: no object store is configured")
			}
			limited, cancel := context.WithTimeout(ctx, storeTime)
			var err error
			body, err = l.cfg.Objects.Get(limited, one.Object)
			cancel()
			if err != nil {
				return nil, fmt.Errorf("execution state: %w", err)
			}
		} else {
			if one.Inline > len(inline) {
				return nil, ErrGone
			}
			body, inline = inline[:one.Inline], inline[one.Inline:]
		}
		from := len(value)
		var err error
		if value, err = unpacker.DecodeAll(body, value); err != nil || len(value)-from != one.Size {
			return nil, ErrGone
		}
		if sum := sha256.Sum256(value[from:]); hex.EncodeToString(sum[:]) != one.Sum {
			return nil, ErrGone
		}
	}
	return value, nil
}

// cut divides a value where that lets a later one share a piece. The texts of the
// files of an agent come with the start and again with every decision, in the same
// form as long as nobody changed them. Any other division would be right as well:
// the pieces are put together again as they are.
func cut(value []byte) [][]byte {
	const name = `"fileContents":`
	var out [][]byte
	from := 0
	for at := 0; ; {
		i := bytes.Index(value[at:], []byte(name))
		if i < 0 {
			return append(out, value[from:])
		}
		begin := at + i + len(name)
		end := closing(value, begin)
		if at = max(end, begin); end-begin < large {
			continue
		}
		if begin > from {
			out = append(out, value[from:begin])
		}
		out = append(out, value[begin:end])
		if from = end; from == len(value) {
			return out
		}
	}
}

// closing returns where the JSON array ends that begins here, or 0.
func closing(value []byte, at int) int {
	if at >= len(value) || value[at] != '[' {
		return 0
	}
	depth := 0
	for at < len(value) {
		switch value[at] {
		case '[', '{':
			depth++
		case ']', '}':
			if depth--; depth == 0 {
				return at + 1
			}
		case '"':
			for at++; at < len(value) && value[at] != '"'; at++ {
				if value[at] == '\\' {
					at++
				}
			}
		}
		at++
	}
	return 0
}
