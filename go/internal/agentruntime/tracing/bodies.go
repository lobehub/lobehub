package tracing

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/observe"
)

const (
	// largeBody is the size from which a part goes to the bucket by itself. Redis
	// only gets its name then, as "@<object>:<size>:<time>".
	largeBody = 1 << 20
	// mostBodies is how many bytes of them wait here. What comes after is a gap.
	mostBodies = 128 << 20
	// uploadTime is how long this process tries to store one, and bodyTime how
	// long the others wait for it.
	uploadTime = 4 * time.Minute
	bodyTime   = 5 * time.Minute
	// bodyUploads is how many are on their way at once.
	bodyUploads = 4
)

// errNotYet means that a part is still on its way to the bucket.
var errNotYet = errors.New("a part of the trace is still being stored")

// bodies are the parts on their way to the bucket.
type bodies struct {
	bytes  atomic.Int64
	places chan struct{}
}

// reserve makes room for a part, or reports that there is none.
func (b *bodies) reserve(size int) bool {
	if b.bytes.Add(int64(size)) <= mostBodies {
		return true
	}
	b.bytes.Add(-int64(size))
	return false
}

func (b *bodies) free(size int) { b.bytes.Add(-int64(size)) }

func bodyName(body []byte) string { return fingerprint(body) + ".zst" }

// refer is what the queue has instead of a part whose upload begins now.
func (s *Service) refer(name string, size int) []byte {
	return fmt.Appendf(nil, "@%s:%d:%d", name, size, s.now().UnixMilli())
}

// store uploads a part in the background. Its turn goes on meanwhile.
func (s *Service) store(turn, root string, body []byte) {
	started := s.begin(func() {
		defer s.bodies.free(len(body))
		ctx, cancel := context.WithTimeout(s.life, uploadTime)
		defer cancel()
		for wait := time.Second; ; wait = min(2*wait, 30*time.Second) {
			err := s.storeOnce(ctx, root, body)
			if err == nil {
				return
			}
			select {
			case <-ctx.Done():
				s.log.Error("a part of a trace could not be stored", observe.OperationID, turn, "bytes", len(body), "error", err)
				return
			case <-time.After(wait):
			}
		}
	})
	if !started {
		s.bodies.free(len(body))
	}
}

func (s *Service) storeOnce(ctx context.Context, root string, body []byte) error {
	select {
	case s.bodies.places <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	defer func() { <-s.bodies.places }()
	return s.recordings.Put(ctx, root+bodyName(body), body)
}

// fetch puts the parts from the bucket back into the queue. One that never got
// there is empty, which makes its step a gap.
func (s *Service) fetch(ctx context.Context, a *about, items []string) error {
	for i, one := range items {
		head, body, _ := strings.Cut(one, ":")
		if !strings.HasPrefix(body, "@") {
			continue
		}
		fields := strings.Split(body[1:], ":")
		if len(fields) != 3 {
			items[i] = head + ":"
			continue
		}
		at, _ := strconv.ParseInt(fields[2], 10, 64)
		stored, err := s.recordings.Get(ctx, a.Root+fields[0])
		switch {
		case err == nil:
		case errors.Is(err, errMissing) && s.now().Sub(time.UnixMilli(at)) < bodyTime:
			return errNotYet
		case errors.Is(err, errMissing), errors.Is(err, errCorrupt), errors.Is(err, errInvalid):
			stored = nil
		default:
			return err
		}
		items[i] = head + ":" + string(stored)
	}
	return nil
}

// Contents keeps large parts of running turns in the bucket of the recordings, in
// a directory of their own.
func Contents(recordings Bucket) state.Objects { return contents{newSegments(recordings)} }

type contents struct{ *segments }

func (c contents) Put(ctx context.Context, name string, body []byte) error {
	// The files of an agent come again with every decision.
	if c.has(ctx, name, body) {
		return nil
	}
	return c.segments.Put(ctx, name, body)
}

func (c contents) Get(ctx context.Context, name string) ([]byte, error) {
	body, err := c.segments.Get(ctx, name)
	if errors.Is(err, errMissing) || errors.Is(err, errCorrupt) || errors.Is(err, errInvalid) {
		err = fmt.Errorf("%w: %w", state.ErrGone, err)
	}
	return body, err
}
