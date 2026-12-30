package engine

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

func text(size int) modelruntime.Event {
	return modelruntime.Event{Type: "text", Data: strings.Repeat("a", size)}
}

// The cases of modelWaitNotice.test.ts, with the same times.
func TestWhenPeopleAreToldThatAModelIsSlow(t *testing.T) {
	const enough = 1_000_000
	type do = func(w *modelWait)
	wait := func(d time.Duration) do { return func(*modelWait) { time.Sleep(d); synctest.Wait() } }
	heard, end := (*modelWait).heard, (*modelWait).close
	says := func(size int) do { return func(w *modelWait) { w.wrote(text(size)) } }
	repeat := func(times int, steps ...do) do {
		return func(w *modelWait) {
			for range times {
				for _, step := range steps {
					step(w)
				}
			}
		}
	}
	for name, one := range map[string]struct {
		steps []do
		// want has the second of each change, its name and the second it is about.
		want string
	}{
		"not before two minutes":        {[]do{wait(119 * time.Second)}, ""},
		"no answer":                     {[]do{wait(299 * time.Second)}, "120 first_chunk 0"},
		"an answer that comes late":     {[]do{wait(130 * time.Second), says(enough), wait(100 * time.Second)}, "120 first_chunk 0, 130 resumed 0"},
		"an answer that stops":          {[]do{wait(10 * time.Second), says(enough), wait(300 * time.Second)}, "130 stream_idle 10"},
		"it goes on and stops again":    {[]do{says(enough), wait(130 * time.Second), heard, wait(120 * time.Second)}, "120 stream_idle 0, 130 resumed 0, 250 stream_idle 130"},
		"comments alone":                {[]do{repeat(29, wait(10*time.Second), heard)}, ""},
		"comments do not count as text": {[]do{repeat(31, wait(10*time.Second), heard)}, "300 too_slow 0"},
		"a slow answer":                 {[]do{repeat(31, says(5), wait(10*time.Second))}, "300 too_slow 0"},
		"a slow answer that catches up": {[]do{repeat(31, says(5), wait(10*time.Second)), says(1000), wait(100 * time.Second)}, "300 too_slow 0, 310 resumed 0"},
		"it falls behind again at once": {[]do{repeat(31, says(5), wait(10*time.Second)), says(165), repeat(7, wait(10*time.Second), heard)},
			"300 too_slow 0, 310 resumed 0, 370 too_slow 0"},
		"it goes on within the same millisecond": {[]do{wait(120 * time.Second), says(enough)}, "120 first_chunk 0, 120 resumed 0"},
		"silence says more than speed":           {[]do{says(5), wait(320 * time.Second), heard}, "120 stream_idle 0, 320 too_slow 0"},
		"one document":                           {[]do{func(w *modelWait) { w.asked(true) }, wait(299 * time.Second)}, ""},
		"a document that takes long":             {[]do{func(w *modelWait) { w.asked(true) }, wait(310 * time.Second)}, "300 too_slow 0"},
		"the next channel streams":               {[]do{func(w *modelWait) { w.asked(true) }, wait(200 * time.Second), func(w *modelWait) { w.asked(false) }}, "200 first_chunk 0"},
		"an image is enough":                     {[]do{func(w *modelWait) { w.wrote(modelruntime.Event{Type: "base64_image"}) }, repeat(50, wait(100*time.Second), heard)}, ""},
		"the request ends":                       {[]do{wait(125 * time.Second), end, wait(time.Hour)}, "120 first_chunk 0, 125 ended 0"},
		"it ends without a notice":               {[]do{wait(100 * time.Second), end, heard, wait(time.Hour)}, ""},
		// 1 character a second is the limit: it falls below that again and again.
		"at the edge": {[]do{says(299), repeat(300, wait(time.Second), says(1))}, ""},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				begun := time.Now()
				var got []string
				var before int64
				w := normalPatience.watch(func(state string, at, since time.Time) {
					if at.UnixMilli() <= before {
						t.Error("two changes have no order")
					}
					before = at.UnixMilli()
					got = append(got, fmt.Sprintf("%.0f %s %.0f", at.Sub(begun).Seconds(), state, since.Sub(begun).Seconds()))
				})
				for _, step := range one.steps {
					step(w)
				}
				if all := strings.Join(got, ", "); all != one.want {
					t.Errorf("got  %s\nwant %s", all, one.want)
				}
				w.close()
			})
		})
	}
}

func TestManyLinesSetFewTimersForTheNotice(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		w := normalPatience.watch(func(string, time.Time, time.Time) { t.Error("told") })
		defer w.close()
		w.wrote(text(1_000_000))
		timer := w.timer
		if n := testing.AllocsPerRun(10_000, w.heard); n != 0 || w.timer != timer {
			t.Errorf("a line sets a timer: %v allocations", n)
		}
	})
}

// short is a patience that a test can wait for.
var short = Patience{First: 40 * time.Millisecond, Idle: 40 * time.Millisecond, Slow: time.Hour, Again: 10 * time.Millisecond}

// notices are the changes people were shown. The caller holds the lock.
func (w *world) notices() (out []object) {
	for _, u := range w.shown {
		if data := obj(u.Data); u.Kind == "step_complete" && data.Get("phase") == "model_wait" {
			out = append(out, obj(data.Get("modelWait")))
		}
	}
	return out
}

func (w *world) noticed(want ...string) {
	w.t.Helper()
	w.mu.Lock()
	defer w.mu.Unlock()
	var got []string
	calls := map[string]bool{}
	for _, one := range w.notices() {
		got = append(got, str(one.Get("state")))
		calls[str(one.Get("llmCallId"))] = true
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		w.t.Fatalf("got %v, want %v", got, want)
	}
	if calls[""] {
		w.t.Fatal("a notice does not say which request it is about")
	}
}

func TestPeopleAreToldOfASilentModel(t *testing.T) {
	w := newWorld(t)
	w.patience = short
	w.replies = []reply{func(ctx context.Context, r *Request) (*completion, error) {
		w.until("the notice", func() bool { return len(w.notices()) == 1 })
		r.Heard()
		w.until("the end of it", func() bool { return len(w.notices()) == 2 })
		return says("done")(ctx, r)
	}}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	w.noticed("first_chunk", "resumed")
	first := w.notices()[0]
	w.equal(first.Get("llmCallId"), w.requests[0].LLMCall)
	if lasted := first.Get("elapsedMs").(float64); lasted < 40 || first.Get("at").(float64)-first.Get("since").(float64) != lasted {
		t.Error(string(js.Stringify(first)))
	}
	if logged := w.lines.text.String(); !strings.Contains(logged, `"event":"agent.model_wait"`) || !strings.Contains(logged, `"state":"first_chunk"`) {
		t.Error("the log does not have it")
	}
}

// A slow tool is no slow model.
func TestASlowToolIsNoSlowModel(t *testing.T) {
	w := newWorld(t)
	w.patience = short
	w.replies = []reply{says("", `read {"path":"a"}`), says("done")}
	w.tools = map[string]tool{"read": func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
		time.Sleep(150 * time.Millisecond)
		return gives("text")(ctx, r, receive)
	}}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	w.noticed()
}

func TestAFailedRequestTakesItsNoticeBack(t *testing.T) {
	w := newWorld(t)
	w.patience, w.quick = short, true
	w.replies = []reply{func(context.Context, *Request) (*completion, error) {
		w.until("the notice", func() bool { return len(w.notices()) == 1 })
		return nil, &modelruntime.Failure{Type: "ProviderBizError", Message: "busy", Detail: js.Obj("errorType", "ProviderBizError"), Status: 500}
	}, says("done")}
	w.start(w.request())
	w.engine()
	w.finished("done", "done")
	w.noticed("first_chunk", "ended")
}

func TestPeopleAreToldOfASilentDevice(t *testing.T) {
	alive := &agentruntimev1.RelayModelCallEvent{Kind: &agentruntimev1.RelayModelCallEvent_Chunks{Chunks: &agentruntimev1.RelayedChunks{ProviderAlive: true}}}
	keepalive := chunks()
	for name, one := range map[string]struct {
		between     *agentruntimev1.RelayModelCallEvent
		model, chat string
		want        []string
	}{
		"nothing but the host":     {keepalive, "m", `{}`, []string{"first_chunk", "resumed"}},
		"comments":                 {alive, "m", `{}`, nil},
		"one document":             {keepalive, "m", `{"enableStreaming":false}`, nil},
		"a model without a stream": {keepalive, "o1-pro", `{}`, nil},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.patience = Patience{First: 200 * time.Millisecond, Idle: 200 * time.Millisecond, Slow: time.Hour, Again: time.Hour}
			r := w.relaying()
			r.Route.Model = one.model
			r.Context.MaterialsJson = strings.Replace(r.Context.MaterialsJson, `"chatConfig":{}`, `"chatConfig":`+one.chat, 1)
			w.devices = []relayed{func(ctx context.Context, r *agentruntimev1.RelayModelCallRequest, receive func(*agentruntimev1.RelayModelCallEvent) error) error {
				for range 40 {
					if err := receive(one.between); err != nil {
						return err
					}
					time.Sleep(10 * time.Millisecond)
				}
				return deviceSays("hello")(ctx, r, receive)
			}}
			w.start(r)
			w.engine()
			w.finished("done", "done")
			w.noticed(one.want...)
		})
	}
}

// The model that writes a summary can be another one than that of the turn.
func TestASlowSummaryIsOfItsOwnModel(t *testing.T) {
	w := newWorld(t)
	w.patience = short
	r := w.long(func(ctx context.Context, r *Request) (*completion, error) {
		if r.Route.GetModel() == "small" {
			w.until("the notice", func() bool { return len(w.notices()) == 1 })
		}
		return says("done")(ctx, r)
	})
	r.Compression.SummaryRoute.Provider = "cheap"
	w.start(r)
	w.engine()
	w.finished("done", "done")
	for line := range strings.Lines(w.lines.text.String()) {
		if strings.Contains(line, `"event":"agent.model_wait"`) {
			if !strings.Contains(line, `"model":"small","provider":"cheap"`) {
				t.Error(line)
			}
			return
		}
	}
	t.Fatal("no notice was logged")
}
