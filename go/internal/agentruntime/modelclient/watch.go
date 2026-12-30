package modelclient

import (
	"context"
	"math"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// Port of adapters/modelResponseWatch.ts: ending a call whose provider stopped
// answering. The limits in web.go are of one connection, and a request is sent
// again after them. These are of the whole call, repeats included, and take the
// place of the shorter ones there.

const responseTimeout = "ProviderResponseTimeout"

// patience is how long a provider may take. Zero is no limit.
type patience struct {
	// first is until anything arrives, idle between two things that do. A
	// comment of a stream is one: relays send them while a model thinks.
	first, idle time.Duration
	// slow is when the average speed is looked at for the first time, and every
	// again later. A long answer alone is no reason to stop.
	slow, again time.Duration
}

// leastSpeed is in characters a second, far below any usable model.
const leastSpeed = 1

func newPatience(env func(string) (string, bool)) patience {
	limit := func(name string, normal time.Duration) time.Duration {
		text, _ := env(name)
		if ms, err := strconv.Atoi(strings.TrimSpace(text)); err == nil && ms >= 0 {
			return time.Duration(ms) * time.Millisecond
		}
		return normal
	}
	return patience{
		first: limit("MODEL_FIRST_CHUNK_TIMEOUT", 600*time.Second),
		idle:  limit("MODEL_STREAM_IDLE_TIMEOUT", 300*time.Second),
		slow:  limit("MODEL_SLOW_RESPONSE_TIMEOUT", 900*time.Second),
		again: time.Minute,
	}
}

// watch follows one call. A nil watch does nothing.
type watch struct {
	patience
	cancel  context.CancelCauseFunc
	started time.Time

	mu            sync.Mutex
	over          bool
	silence, pace *time.Timer
	// last is when something arrived, zero before anything has.
	last    time.Time
	written float64
}

// lateAnswer is why a watch ended a call.
type lateAnswer struct {
	stage          string
	limit, elapsed time.Duration
}

var lateWords = map[string]string{
	"first_chunk": "The model provider did not start to answer in time",
	"stream_idle": "The model provider stopped sending its answer",
	"too_slow":    "The model provider answered too slowly to finish",
}

func (l *lateAnswer) Error() string { return lateWords[l.stage] }

func (l *lateAnswer) failure(name string) *modelruntime.Failure {
	return &modelruntime.Failure{Type: responseTimeout, Name: "Error", Message: l.Error(), Thrown: true, Detail: js.Obj(
		"error", js.Obj("elapsedMs", float64(l.elapsed.Milliseconds()), "stage", l.stage, "timeoutMs", float64(l.limit.Milliseconds()), "message", l.Error()),
		"errorType", responseTimeout, "provider", name,
	)}
}

func (p patience) watch(cancel context.CancelCauseFunc) *watch {
	w := &watch{patience: p, cancel: cancel, started: time.Now()}
	w.mu.Lock()
	defer w.mu.Unlock()
	w.wait(p.first)
	if p.slow > 0 {
		w.pace = time.AfterFunc(p.slow, w.checkSpeed)
	}
	return w
}

// wait has the silence looked at once left is over. The caller holds the lock.
func (w *watch) wait(left time.Duration) {
	if w.silence != nil {
		w.silence.Stop()
	}
	if left > 0 {
		w.silence = time.AfterFunc(left, w.checkSilence)
	}
}

// checkSilence ends the call, or goes on with what is left of the wait. What
// arrives only leaves its time: a stream can bring very many lines.
func (w *watch) checkSilence() {
	w.mu.Lock()
	defer w.mu.Unlock()
	stage, limit, since := "first_chunk", w.first, w.started
	if !w.last.IsZero() {
		stage, limit, since = "stream_idle", w.idle, w.last
	}
	if w.over || limit == 0 {
		return
	}
	if left := limit - time.Since(since); left > 0 {
		w.wait(left)
		return
	}
	w.stop(stage, limit)
}

// stop ends the call. The caller holds the lock.
func (w *watch) stop(stage string, limit time.Duration) {
	if !w.over {
		w.over = true
		w.cancel(&lateAnswer{stage, limit, time.Since(w.started)})
	}
}

func (w *watch) checkSpeed() {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.written < time.Since(w.started).Seconds()*leastSpeed {
		w.stop("too_slow", w.slow)
	} else if !w.over {
		w.pace = time.AfterFunc(w.again, w.checkSpeed)
	}
}

// document says that the answer is one document. Its first byte is all of it.
func (w *watch) document() {
	if w == nil {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	w.first, w.idle = 0, 0
	if w.silence != nil {
		w.silence.Stop()
	}
}

// heard is told of everything the provider sends.
func (w *watch) heard() {
	w.mu.Lock()
	defer w.mu.Unlock()
	first := w.last.IsZero()
	w.last = time.Now()
	if first && !w.over {
		w.wait(w.idle)
	}
}

// wrote counts the output of an event.
func (w *watch) wrote(event modelruntime.Event) {
	size := 0.0
	switch event.Type {
	case "text", "reasoning":
		size = float64(js.Units(js.AsString(event.Data)))
	case "content_part", "reasoning_part":
		part := js.AsObject(event.Data)
		if size = float64(js.Units(js.AsString(part.Get("content")))); part.Get("partType") == "image" {
			size = math.Inf(1)
		}
	case "base64_image":
		size = math.Inf(1)
	case "tool_calls":
		calls, _ := js.AsArray(event.Data)
		for _, call := range calls {
			size += float64(js.Units(js.AsString(js.AsObject(js.AsObject(call).Get("function")).Get("arguments"))))
		}
	}
	w.mu.Lock()
	w.written += size
	w.mu.Unlock()
}

func (w *watch) close() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.over = true
	for _, timer := range []*time.Timer{w.silence, w.pace} {
		if timer != nil {
			timer.Stop()
		}
	}
}

// watched is chat on a channel that may not keep the turn waiting.
func (u *Upstream) watched(ctx context.Context, request *engine.Request, ch *channel, emit func(modelruntime.Event) error) (*modelruntime.Completion, error) {
	limited, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	w := u.patience.watch(cancel)
	defer w.close()
	ch.watch = w
	completion, err := u.chat(limited, request, ch, func(event modelruntime.Event) error {
		w.wrote(event)
		return emit(event)
	})
	// Whoever stopped the turn itself keeps the word.
	if late, ok := context.Cause(limited).(*lateAnswer); ok && err != nil && ctx.Err() == nil {
		return completion, late.failure(ch.name)
	}
	return completion, err
}
