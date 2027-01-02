package metrics

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/lobehub/lobehub/go/internal/observe"
	"github.com/lobehub/lobehub/go/internal/testutil/testheap"
)

// scrape returns the samples without the label engine.
func scrape(t *testing.T, r *observe.Registry) map[string]float64 {
	t.Helper()
	w := httptest.NewRecorder()
	r.Handler().ServeHTTP(w, httptest.NewRequest("GET", "/metrics", nil))
	out := map[string]float64{}
	for _, line := range strings.Split(w.Body.String(), "\n") {
		at := strings.LastIndexByte(line, ' ')
		if at < 0 || line[0] == '#' {
			continue
		}
		name := line[:at]
		for _, form := range []string{`{engine="go-v1"}`, `,engine="go-v1"`, `engine="go-v1",`} {
			name = strings.Replace(name, form, "", 1)
		}
		value, err := strconv.ParseFloat(line[at+1:], 64)
		if err != nil {
			t.Fatal(line)
		}
		out[name] = value
	}
	return out
}

func TestTheStreamThatBothEnginesReport(t *testing.T) {
	var stream struct {
		Events []struct {
			Kind, Provider, Status, Reason, Trigger, Attribution, Stage string
			FirstMs, TookMs, WallMs                                     int
			Attempts, Steps                                             int
			Complete                                                    bool
			Cost                                                        float64
		}
		Expected map[string]float64
		Absent   []string
	}
	text, err := os.ReadFile("stream.json")
	if err == nil {
		err = json.Unmarshal(text, &stream)
	}
	if err != nil {
		t.Fatal(err)
	}
	r := observe.NewRegistry(observe.Info{})
	m := New(r.Registerer())
	ms := func(n int) time.Duration { return time.Duration(n) * time.Millisecond }
	for _, e := range stream.Events {
		switch e.Kind {
		case "reply":
			m.Replied(Reply{Provider: e.Provider, First: ms(e.FirstMs), Took: ms(e.TookMs), Attempts: e.Attempts, Complete: e.Complete})
		case "wait":
			m.Waited(e.Provider, e.Stage)
		case "tools":
			m.Tools(ms(e.TookMs))
		case "step":
			m.Step()
		case "stop":
			m.Stopped(Stop{Status: e.Status, Reason: e.Reason, Trigger: e.Trigger, Attribution: e.Attribution, Wall: ms(e.WallMs), Steps: e.Steps, Cost: e.Cost})
		default:
			t.Fatal(e.Kind)
		}
	}
	got := scrape(t, r)
	for name, want := range stream.Expected {
		if value, ok := got[name]; !ok || math.Abs(value-want) > 1e-9 {
			t.Errorf("%s is %v, want %v", name, value, want)
		}
	}
	for _, name := range stream.Absent {
		if _, ok := got[name]; ok {
			t.Errorf("%s is there", name)
		}
	}
	for name := range got {
		if strings.Contains(name, "somebody") || strings.Contains(name, "client") && strings.Contains(name, "trigger=\"a") {
			t.Errorf("a value from outside became a label: %s", name)
		}
	}
}

// A series stays for the life of the process. Its labels must not keep the document
// that one of them was read from.
func TestASeriesDoesNotKeepADocument(t *testing.T) {
	m := New(observe.NewRegistry(observe.Info{}).Registerer())
	provider, kept := testheap.Part("openai")
	m.Replied(Reply{Provider: provider, Attempts: 1, Complete: true})
	if kept(m) {
		t.Error("the document is still in memory")
	}
}

func TestNothingToCountWith(t *testing.T) {
	var m *Metrics
	m.Stopped(Stop{})
	m.Step()
	m.Tools(1)
	m.Replied(Reply{})
	m.Claimed("start", 1)
	m.Started("accepted")
	m.Renewed("ok", 1)
	m.BrokeOff("lost")
	m.Event("finished", "delivered")
	m.TraceGap()
	m.Moved()
	m.Trace("final", 1, nil)
	m.Called("OnTurnEvent", 1, nil)
}

func TestAnAnswerOfTheDatabaseIsNoOutage(t *testing.T) {
	gone, cancel := context.WithCancel(context.Background())
	cancel()
	for _, c := range []struct {
		ctx  context.Context
		err  error
		want bool
	}{
		{t.Context(), nil, false}, {t.Context(), pgx.ErrNoRows, false}, {t.Context(), &pgconn.PgError{Code: "23505"}, false}, {t.Context(), &pgconn.PgError{Code: "40001"}, false},
		{t.Context(), &pgconn.PgError{Code: "57P01"}, true}, {t.Context(), &pgconn.PgError{Code: "42501"}, true}, {t.Context(), errors.New("connection refused"), true},
		{gone, errors.New("canceled"), false},
	} {
		if got := serverFailed(c.ctx, c.err); got != c.want {
			t.Errorf("%v: %v", c.err, got)
		}
	}
}

func TestCallsToTheHost(t *testing.T) {
	r := observe.NewRegistry(observe.Info{})
	m := New(r.Registerer())
	m.Called("OnTurnEvent", time.Second, nil)
	m.Called("ExecuteTool", time.Second, connect.NewError(connect.CodeUnavailable, errors.New("away")))
	got := scrape(t, r)
	if got[`agent_runtime_worker_host_rpc_seconds_count{code="ok",method="OnTurnEvent"}`] != 1 || got[`agent_runtime_worker_host_rpc_seconds_count{code="unavailable",method="ExecuteTool"}`] != 1 {
		t.Fatal(got)
	}
}

// A watchdog ends runs too, but has no turns of its own to wait or to renew.
func TestAWatchdogHasOnlyItsPart(t *testing.T) {
	r := observe.NewRegistry(observe.Info{})
	m := NewWatchdog(r.Registerer())
	m.Stopped(Stop{Status: "abandoned", Reason: "lease_expired"})
	m.Renewed("ok", time.Second)
	m.BrokeOff("error")
	got := scrape(t, r)
	if got[`lobehub_agent_runs_stopped_total{attribution="unknown",reason="lease_expired",status="abandoned",trigger="other"}`] != 1 {
		t.Error(got)
	}
	for name := range got {
		if strings.HasPrefix(name, "agent_runtime_worker_") || strings.Contains(name, "lease_renewals") {
			t.Error(name)
		}
	}
}
