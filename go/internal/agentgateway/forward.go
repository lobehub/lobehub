package agentgateway

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/coder/websocket"
	"golang.org/x/sync/semaphore"

	"github.com/lobehub/lobehub/go/internal/bridge"
)

const (
	// mostBatch is how large the events of a batch may be together. The rest of
	// a frame is for what surrounds them.
	mostBatch = maxFrameSize - 8<<10
	// together is how long a frame may take that was announced. It can be large.
	together = 100 * time.Millisecond
)

func (f *frame) publishes() bool {
	return f.Init == nil && (f.Type == "publish" || f.Type == "end") && validID(f.EventID)
}

func (f *frame) size() int { return len(f.Event) + len(f.EventID) + 64 }

// arrived is a frame and how many bytes of the connection it was. That counts
// whatever is in it, also what is refused later.
type arrived struct {
	frame
	bytes int64
}

// inbox reads what a worker sends while the edge is busy with what came before.
type inbox struct {
	frames chan arrived
	// room bounds what waits in frames, and next has little more than a batch.
	room *semaphore.Weighted
	next []frame
}

func readAhead(ctx context.Context, ws *websocket.Conn) *inbox {
	in := &inbox{frames: make(chan arrived, MostTogether), room: semaphore.NewWeighted(maxFrameSize)}
	go func() {
		defer close(in.frames)
		for {
			read, stop := context.WithTimeout(ctx, publisherIdle)
			_, raw, err := ws.Read(read)
			stop()
			if err != nil {
				return
			}
			// The connection takes no larger ones, and more than there is would
			// wait forever.
			f := arrived{bytes: int64(min(len(raw), maxFrameSize))}
			if json.Unmarshal(raw, &f.frame) != nil {
				_ = ws.Close(websocket.StatusInvalidFramePayloadData, "invalid JSON")
				return
			}
			if in.room.Acquire(ctx, f.bytes) != nil {
				return
			}
			select {
			case in.frames <- f:
			case <-ctx.Done():
				return
			}
		}
	}()
	return in
}

func (in *inbox) take(f arrived) {
	in.room.Release(f.bytes)
	in.next = append(in.next, f.frame)
}

// batch waits for something to pass on and returns what the edge can take at
// once, or nothing when the worker is gone. A frame that is no event comes alone.
func (in *inbox) batch() []frame {
	if len(in.next) == 0 {
		f, ok := <-in.frames
		if !ok {
			return nil
		}
		in.take(f)
	}
	for len(in.next) < MostTogether && in.fitting() == len(in.next) {
		f, ok := in.another(in.next[len(in.next)-1].More)
		if !ok {
			break
		}
		in.take(f)
	}
	n := in.fitting()
	batch := in.next[:n:n]
	for i := range batch {
		batch[i].More = false
	}
	if in.next = in.next[n:]; len(in.next) == 0 {
		// Or what was sent stays in memory until the next one comes.
		in.next = nil
	}
	return batch
}

// another is a frame that is there already, or that was announced.
func (in *inbox) another(announced bool) (f arrived, ok bool) {
	if !announced {
		select {
		case f, ok = <-in.frames:
		default:
		}
		return f, ok
	}
	wait := time.NewTimer(together)
	defer wait.Stop()
	select {
	case f, ok = <-in.frames:
	case <-wait.C:
	}
	return f, ok
}

// fitting is how many of the next frames may go together: nothing follows the
// end, and no event is in a batch twice.
func (in *inbox) fitting() int {
	size, ids := 0, map[string]bool{}
	for i, f := range in.next {
		size += f.size()
		if i > 0 && (!f.publishes() || ids[f.EventID] || size > mostBatch) {
			return i
		}
		if !f.publishes() || f.Type == "end" {
			return i + 1
		}
		ids[f.EventID] = true
	}
	return len(in.next)
}

// forwardEvents passes the events of a worker on to the edge. While it waits for
// the edge it reads on, and what came meanwhile goes together: a batch takes the
// edge as long as a single event.
func forwardEvents(ctx context.Context, stop context.CancelFunc, ws *websocket.Conn, link agentLink, seen *broadcast) {
	in := readAhead(ctx, ws)
	defer func() {
		stop()
		for range in.frames {
		}
	}()
	for {
		batch := in.batch()
		if batch == nil {
			return
		}
		if !batch[0].publishes() {
			seen.heard(batch[0], "unexpected_frame", refused("unexpected_frame"))
			reject(ctx, ws)
			return
		}
		send, cancel := context.WithTimeout(ctx, writeTimeout)
		err := link.Call(send, "batch", batch, nil)
		for errors.Is(err, bridge.ErrTooLarge) && len(batch) > 1 {
			// It did not leave this process. The peer takes less than this one.
			half := len(batch) / 2
			in.next = append(batch[half:], in.next...)
			batch = batch[:half]
			err = link.Call(send, "batch", batch, nil)
		}
		cancel()
		seen.calls++
		if err != nil {
			// The edge took none of them, and does not say which one it was.
			seen.together = len(batch)
			seen.heard(batch[0], bridgeReason(err), err)
			reject(ctx, ws)
			return
		}
		for _, f := range batch {
			seen.heard(f, "", nil)
			if respond(ctx, ws, response{Type: "ack", EventID: f.EventID}) != nil || f.Type == "end" {
				return
			}
		}
	}
}
