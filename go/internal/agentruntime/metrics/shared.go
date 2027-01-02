// Package metrics counts what Agent Runtime does, for Prometheus.
//
// Series that begin with lobehub_agent_ mean the same as those of the previous
// engine and differ only in the label engine, so one panel can compare both.
// shared.json says what they are. What exists only here begins with agent_runtime_.
//
// No label has a value that a user can make up, and none names a user, a
// topic, an agent, a run, a tool or a model: every value is kept in memory, by
// this process and by Prometheus.
package metrics

import (
	_ "embed"
	"encoding/json"
	"time"

	"github.com/prometheus/client_golang/prometheus"
)

//go:embed shared.json
var sharedText []byte

type contract struct {
	Labels  map[string][]string
	Metrics map[string]struct {
		Type    string
		Labels  []string
		Buckets []float64
	}
}

var (
	shared contract
	known  = map[string]map[string]string{}
)

func init() {
	if err := json.Unmarshal(sharedText, &shared); err != nil {
		panic(err)
	}
	for label, values := range shared.Labels {
		known[label] = map[string]string{}
		for _, value := range values {
			known[label][value] = value
		}
	}
}

// among returns the value when its label knows it, and other for the rest. A series
// stays for the life of the process, so it gets the string of the label: the caller's
// can be a piece of a large document.
func among(label, value string) string {
	if own, ok := known[label][value]; ok {
		return own
	}
	return "other"
}

func sharedCounter(name, help string) *prometheus.CounterVec {
	return prometheus.NewCounterVec(prometheus.CounterOpts{Name: name, Help: help}, shared.Metrics[name].Labels)
}

func sharedHistogram(name, help string) *prometheus.HistogramVec {
	return prometheus.NewHistogramVec(prometheus.HistogramOpts{Name: name, Help: help, Buckets: shared.Metrics[name].Buckets}, shared.Metrics[name].Labels)
}

// runs are the series that both engines have.
type runs struct {
	stopped, steps, calls, retries, waits *prometheus.CounterVec
	wall, phases, ttft, cost, size        *prometheus.HistogramVec
}

func newRuns(to prometheus.Registerer) *runs {
	r := &runs{
		stopped: sharedCounter("lobehub_agent_runs_stopped_total", "Runs that ended (done, error, interrupted, abandoned) or began to wait (waiting_*), by what started them. Attribution says whose fault an error is."),
		steps:   sharedCounter("lobehub_agent_steps_total", "Steps of runs. All of this engine are executed: there is no queue that delivers one twice."),
		calls:   sharedCounter("lobehub_agent_llm_calls_total", "Requests for a reply with all their attempts, by provider. Incomplete ones failed or were stopped."),
		retries: sharedCounter("lobehub_agent_llm_retries_total", "Attempts to get a reply after the first one."),
		waits:   sharedCounter("lobehub_agent_model_waits_total", "Times a model kept a run waiting so long that people were told: nothing arrived yet (first_chunk), nothing more came (stream_idle) or hardly any output did (too_slow). The request goes on."),
		wall:    sharedHistogram("lobehub_agent_run_wall_seconds", "From the creation of a run to its end, waits included."),
		phases:  sharedHistogram("lobehub_agent_step_phase_seconds", "Parts of a step: until the first piece of the reply (llm.ttft), until its end (llm.stream), and the time of its tools added up (tool)."),
		ttft:    sharedHistogram("lobehub_agent_llm_ttft_seconds", "From the first attempt to get a reply to its first piece."),
		cost:    sharedHistogram("lobehub_agent_run_cost_usd", "What a run cost until its end, in US dollars."),
		size:    sharedHistogram("lobehub_agent_run_steps", "Steps of a run that ended."),
	}
	to.MustRegister(r.stopped, r.steps, r.calls, r.retries, r.waits, r.wall, r.phases, r.ttft, r.cost, r.size)
	return r
}

// Stop is a run that ended or waits.
type Stop struct {
	Status, Reason, Trigger string
	// Attribution says whose fault an error is, or is empty.
	Attribution string
	// Wall is negative when nobody knows when the run began.
	Wall  time.Duration
	Steps int
	Cost  float64
}

// Ended reports whether the run is over, not only waiting.
func (s Stop) Ended() bool {
	switch s.Status {
	case "done", "error", "interrupted", "abandoned":
		return true
	}
	return false
}

// Stopped counts a run once for every time it stops.
func (m *Metrics) Stopped(s Stop) {
	if m == nil {
		return
	}
	fault := "none"
	if s.Status == "error" || s.Status == "abandoned" {
		fault = "unknown"
		if s.Attribution != "" {
			fault = among("attribution", s.Attribution)
		}
	}
	status := among("status", s.Status)
	m.runs.stopped.With(prometheus.Labels{"attribution": fault, "reason": among("reason", s.Reason), "status": status, "trigger": among("trigger", s.Trigger)}).Inc()
	if !s.Ended() {
		return
	}
	if s.Wall >= 0 {
		m.runs.wall.WithLabelValues(status).Observe(s.Wall.Seconds())
	}
	m.runs.size.WithLabelValues().Observe(float64(s.Steps))
	m.runs.cost.WithLabelValues().Observe(s.Cost)
}

// Step counts a step.
func (m *Metrics) Step() {
	if m != nil {
		m.runs.steps.WithLabelValues("executed").Inc()
	}
}

// Tools adds the time of the calls of one step.
func (m *Metrics) Tools(took time.Duration) {
	if m != nil && took > 0 {
		m.runs.phases.WithLabelValues("tool").Observe(took.Seconds())
	}
}

// Waited counts that people were told that a model keeps them waiting.
func (m *Metrics) Waited(provider, stage string) {
	if m != nil {
		m.runs.waits.With(prometheus.Labels{"provider": among("provider", provider), "stage": among("stage", stage)}).Inc()
	}
}

// Reply is a request for a reply, with all its attempts.
type Reply struct {
	Provider string
	// First is until the first piece, or zero when none came.
	First time.Duration
	Took  time.Duration
	// Attempts counts from 1.
	Attempts int
	Complete bool
}

func (m *Metrics) Replied(r Reply) {
	if m == nil {
		return
	}
	provider, outcome := among("provider", r.Provider), "incomplete"
	if r.Complete {
		outcome = "completed"
	}
	m.runs.calls.With(prometheus.Labels{"outcome": outcome, "provider": provider}).Inc()
	if r.Attempts > 1 {
		m.runs.retries.WithLabelValues(provider).Add(float64(r.Attempts - 1))
	}
	if r.First > 0 {
		m.runs.ttft.WithLabelValues().Observe(r.First.Seconds())
		m.runs.phases.WithLabelValues("llm.ttft").Observe(r.First.Seconds())
	}
	if r.Complete {
		m.runs.phases.WithLabelValues("llm.stream").Observe(r.Took.Seconds())
	}
}
