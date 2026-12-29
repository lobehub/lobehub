package engine

import (
	"context"
	"errors"
	"slices"
	"time"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
)

// contentFields of a StartRequest can have the history and whole files. The end
// of a turn needs none of them.
var contentFields = []protoreflect.Name{"context", "toolset", "cause"}

// Divide encodes a request in two parts: what the end of the turn needs, and the
// rest. The second one can be large.
func Divide(start *agentruntimev1.StartRequest) (head, content []byte, err error) {
	small, large := &agentruntimev1.StartRequest{}, &agentruntimev1.StartRequest{}
	start.ProtoReflect().Range(func(field protoreflect.FieldDescriptor, value protoreflect.Value) bool {
		to := small
		if slices.Contains(contentFields, field.Name()) {
			to = large
		}
		to.ProtoReflect().Set(field, value)
		return true
	})
	if head, err = proto.Marshal(small); err == nil {
		content, err = proto.Marshal(large)
	}
	return head, content, err
}

// readStart puts the request together again.
func (t *turn) readStart(start *agentruntimev1.StartRequest) error {
	if err := proto.Unmarshal(t.claim.Parts[state.StartPart], start); err != nil {
		return err
	}
	if t.claim.Parts[state.LostPart] != nil {
		// The database says which answer is the last one, see salvage.
		start.AssistantMessageId = ""
	}
	return proto.UnmarshalOptions{Merge: true}.Unmarshal(t.claim.Parts[state.ContentPart], start)
}

const (
	// light is the size up to which a state is not worth counting. There is
	// memory for that many of them in every slot.
	light = 4 << 20
	// manyUnread is how often in a row a state cannot be read until somebody has
	// to look.
	manyUnread = 10
)

// unreadError means that the state is out of reach for now. That is no crash.
type unreadError struct{ error }

func (e *unreadError) Unwrap() error { return e.error }

// open reads the state of the turn, which takes long when that is large. A turn
// that is only going to end does without what Redis does not have: that may be
// what its workers died of, and an end must not depend on the object store.
func (t *turn) open(ctx context.Context) error {
	if t.claim.Crashes < state.MaxCrashes || !t.claim.Objects {
		err := t.openAll(ctx)
		switch {
		case err == nil:
			return nil
		case ctx.Err() != nil:
			return errors.Join(context.Cause(ctx), err)
		case errors.Is(err, state.ErrGone):
			t.log.Error("a part of the state of a turn is gone", "error", err)
		case t.claim.Crashes >= state.MaxCrashes, t.claim.Stopping, t.claim.Stopped(ctx):
			t.log.Warn("a turn ends without the state that cannot be read", "error", err)
		default:
			return &unreadError{err}
		}
	}
	t.incomplete = true
	err := t.claim.OpenHere(ctx)
	if errors.Is(err, state.ErrGone) || err == nil && (t.claim.Skipped[statePart] || t.claim.Skipped[writesPart]) {
		// The database says what is left of the turn.
		err = t.claim.Forget(ctx)
	}
	if err != nil {
		if ctx.Err() != nil {
			return errors.Join(context.Cause(ctx), err)
		}
		if errors.Is(err, state.ErrLost) {
			return err
		}
		return &unreadError{err}
	}
	return nil
}

// endTime is how long a turn that was stopped waits for its state.
const endTime = 6 * time.Second

// openAll gives up when the turn is stopped meanwhile. One whose stop an earlier
// worker has read already is better off with its state, but does not wait long.
func (t *turn) openAll(ctx context.Context) error {
	reading, cancel := context.WithCancel(ctx)
	if t.claim.Stopping {
		alarm := time.AfterFunc(endTime, cancel)
		defer alarm.Stop()
	}
	defer cancel()
	watching := make(chan struct{})
	go func() {
		defer close(watching)
		for {
			select {
			case <-reading.Done():
				return
			case <-t.signaled:
				if t.claim.Stopped(reading) {
					cancel()
				}
			}
		}
	}()
	err := t.claim.Open(reading)
	cancel()
	<-watching
	// A signal that came in meanwhile is still to be heard.
	nudge(t.signaled)
	return err
}

// putBack leaves the turn to whoever can read its state later.
func (t *turn) putBack(ctx context.Context, cause error) {
	times, err := t.claim.Unread(ctx)
	switch {
	case err != nil && !errors.Is(err, state.ErrLost):
		t.log.Warn("the turn could not be released", "error", err)
	case times >= manyUnread:
		t.log.Error("the state of a turn cannot be read", "times", times, "bytes", t.claim.Size(), "error", cause)
	default:
		t.log.Warn("the state of a turn is read again later", "times", times, "bytes", t.claim.Size(), "error", cause)
	}
}

// giveUp ends a turn that keeps losing its workers, or whose state is not
// complete any more. It says that the user stopped it when that is so.
func (t *turn) giveUp(ctx context.Context) error {
	if t.claim.Parts[state.LostPart] != nil {
		if err := t.salvage(ctx); err != nil {
			return err
		}
	}
	if t.incomplete {
		if err := t.hear(ctx); err != nil {
			return err
		}
		if t.Stop == nil && t.claim.Stopping {
			t.Stop = &stopped{} // What it said is lost with the state.
		}
		if t.Stop != nil {
			return t.halt(ctx)
		}
	}
	t.abandon()
	return nil
}
