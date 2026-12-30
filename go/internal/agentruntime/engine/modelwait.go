package engine

import (
	"math"
	"sync"
	"time"

	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// Port of adapters/modelWaitNotice.ts: telling people that a model keeps them
// waiting, long before modelclient/watch.go ends the request. The rules are the
// same three with shorter times. It covers every request that leaves from here,
// also those that nothing ends, of the deployment's own models. Models on a
// device of the user are out of its scope.
//
// Only output counts here. A comment that a provider sends to keep the
// connection open also keeps the request from being ended, but whoever waits
// still has no answer.

// Patience is how long a request may keep people waiting before they are told.
type Patience struct {
	// First is until there is any output, Idle between two pieces of it.
	First, Idle time.Duration
	// Slow is when the average speed is looked at for the first time.
	Slow time.Duration
	// Again is how often everything is looked at again. Output that caught up is
	// left alone for as long, so that a model at the edge does not flicker, and so
	// is output after a silence, which brought the average down.
	Again time.Duration
}

var normalPatience = Patience{First: 2 * time.Minute, Idle: 2 * time.Minute, Slow: 5 * time.Minute, Again: time.Minute}

// leastSpeed is in characters a second, as where requests are ended.
const leastSpeed = 1

// modelWait follows one request.
type modelWait struct {
	Patience
	// tell gets every change once. State is one of the stages, resumed, or ended
	// when the request is over. Since is when the wait began.
	tell func(state string, at, since time.Time)

	mu             sync.Mutex
	over, document bool
	started        time.Time
	// last is when there was output, zero before there is any.
	last    time.Time
	written float64
	// shown is what people see, "" for nothing.
	shown       string
	told, since time.Time
	slowFrom    time.Time
	timer       *time.Timer
}

func (p Patience) watch(tell func(state string, at, since time.Time)) *modelWait {
	now := time.Now()
	w := &modelWait{Patience: p, tell: tell, started: now, slowFrom: now.Add(p.Slow)}
	w.mu.Lock()
	defer w.mu.Unlock()
	w.look()
	return w
}

// look decides what people should see now, and when to look again. The caller
// holds the lock.
func (w *modelWait) look() {
	if w.timer != nil {
		w.timer.Stop()
	}
	if w.over {
		return
	}
	now, next := time.Now(), w.Again
	silence, since, silent := "first_chunk", w.started, w.started.Add(w.First)
	if !w.last.IsZero() {
		silence, since, silent = "stream_idle", w.last, w.last.Add(w.Idle)
	}
	quiet := !w.document && !now.Before(silent)
	if later := now.Add(w.Again); !quiet && w.shown != "" && w.shown != "too_slow" && later.After(w.slowFrom) {
		w.slowFrom = later
	}
	soon := func(at time.Time) {
		if left := at.Sub(now); left > 0 {
			next = min(next, left)
		}
	}
	// Before this moment the output so far still is enough.
	slow, hasSlow := w.slowFrom, false
	if enough := w.written / leastSpeed; enough < math.MaxInt32 {
		hasSlow = true
		if at := w.started.Add(time.Duration(enough * float64(time.Second))); at.After(slow) {
			slow = at
		}
		soon(slow)
	}
	if !w.document {
		soon(silent)
	}
	switch {
	case quiet:
		w.show(now, silence, since)
	case hasSlow && !now.Before(slow):
		w.show(now, "too_slow", w.started)
	default:
		w.show(now, "", time.Time{})
	}
	w.timer = time.AfterFunc(next, func() {
		w.mu.Lock()
		defer w.mu.Unlock()
		w.look()
	})
}

// show tells of a change. The caller holds the lock.
func (w *modelWait) show(now time.Time, stage string, since time.Time) {
	if stage == w.shown {
		return
	}
	if w.shown == "too_slow" {
		w.slowFrom = now.Add(w.Again)
	}
	// People compare the times in milliseconds. Two changes still have an order.
	if next := w.told.Add(time.Millisecond); now.Before(next) {
		now = next
	}
	state := stage
	switch {
	case stage != "":
		w.since = since
	case w.over:
		state = "ended"
	default:
		state = "resumed"
	}
	w.shown, w.told = stage, now
	w.tell(state, now, w.since)
}

// asked says whether the answer will be one document. Its silence says nothing.
func (w *modelWait) asked(document bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.document != document {
		w.document = document
		w.look()
	}
}

// wrote counts the output of an event, if it brings any. A stream can bring very
// many, so most of them only leave their time.
func (w *modelWait) wrote(event modelruntime.Event) {
	if w == nil || !event.Writes() {
		return
	}
	size := event.Written()
	w.mu.Lock()
	defer w.mu.Unlock()
	w.written += size
	w.last = time.Now()
	if w.shown != "" {
		w.look()
	}
}

// close ends it with the request.
func (w *modelWait) close() {
	if w == nil {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.over {
		return
	}
	w.over = true
	w.timer.Stop()
	w.show(time.Now(), "", time.Time{})
}

// watchWait tells those who watch the turn, the log and the metrics when a
// request keeps them waiting. It is nil for a model on a device: nobody is told
// about that.
func (t *turn) watchWait(request *Request) *modelWait {
	if relays(request.Route) {
		return nil
	}
	// The turn goes on while the request is out, so everything is read now.
	next, model, sampled := t.update("step_complete", t.Answer, nil), t.Call.Model, observe.Sampled(t.id)
	log, viewer, counts := t.log, t.Viewer, t.Metrics
	w := t.Patience.watch(func(state string, at, since time.Time) {
		if state != "resumed" && state != "ended" {
			counts.Waited(model.Provider, state)
		}
		lasted := at.UnixMilli() - since.UnixMilli()
		if sampled {
			log.Info("agent.model_wait", append([]any{
				"event", "agent.model_wait", "state", state, "elapsedMs", lasted, "llmCallId", request.LLMCall,
				"model", model.ID, "provider", model.Provider, "stepIndex", next.Step,
			}, observe.Rate()...)...)
		}
		if viewer == nil {
			return
		}
		u := next
		u.Data = js.Obj("phase", "model_wait", "modelWait", js.Obj(
			"at", float64(at.UnixMilli()), "elapsedMs", float64(lasted), "llmCallId", request.LLMCall, "since", float64(since.UnixMilli()), "state", state,
		))
		viewer.Show(t.id, u)
	})
	request.Asked = w.asked
	return w
}
