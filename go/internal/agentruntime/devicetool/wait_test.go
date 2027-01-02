package devicetool

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"testing/synctest"
	"time"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/engine"
	"github.com/lobehub/lobehub/go/internal/devicegateway"
)

// slow is a gateway whose device works on one call for a while, with the clock of
// a synctest bubble. Only one goroutine of the runner uses it.
type slow struct {
	devicegateway.Client // for what no test here may use
	// ready is closed when the device is done.
	ready chan struct{}
	// deaf gateways do not know that a probe can wait. Broken ones lose the
	// connection of every probe after that time.
	deaf   bool
	broken time.Duration

	dispatched, cancelled int
	asked                 []time.Time
}

// works starts a device that is done after this time.
func works(took time.Duration) *slow {
	g := &slow{ready: make(chan struct{})}
	time.AfterFunc(took, func() { close(g.ready) })
	return g
}

func (g *slow) Lookup(_ context.Context, target devicegateway.Target, _ ...string) (devicegateway.Info, error) {
	return devicegateway.Info{Target: target, Authority: "edge", Online: true, SessionEpoch: 1, RouteVersion: 1}, nil
}

func (g *slow) wait(ctx context.Context, most time.Duration) (devicegateway.Result, error) {
	select {
	case <-g.ready:
		return devicegateway.Result{Status: "completed", Result: json.RawMessage(`{"content":"built","success":true}`)}, nil
	default:
	}
	select {
	case <-ctx.Done():
		return devicegateway.Result{Status: "unknown"}, ctx.Err()
	case <-g.ready:
		return g.wait(ctx, 0)
	case <-time.After(most):
		return devicegateway.Result{Status: "unknown"}, nil
	}
}

func (g *slow) Dispatch(ctx context.Context, _ devicegateway.Request) (devicegateway.Result, error) {
	g.dispatched++
	return g.wait(ctx, 30*time.Second)
}

func (g *slow) Probe(ctx context.Context, request devicegateway.Request) (devicegateway.Result, error) {
	g.asked = append(g.asked, time.Now())
	if g.dispatched == 0 {
		return devicegateway.Result{}, &devicegateway.Refusal{Kind: "probe", Reason: devicegateway.NeverSent}
	}
	wait := time.Duration(request.WaitMS) * time.Millisecond
	switch {
	case g.deaf:
		wait = 0
	case g.broken > 0 && g.broken < wait:
		result, err := g.wait(ctx, g.broken)
		if result.Status != "completed" {
			err = errors.New("connection reset")
		}
		return result, err
	}
	return g.wait(ctx, wait)
}

func (g *slow) Cancel(context.Context, devicegateway.Request) (devicegateway.Result, error) {
	g.cancelled++
	return devicegateway.Result{Status: "unknown"}, nil
}

// kept remembers the way of one call.
type kept struct{ way string }

func (k *kept) Get(context.Context, string, string) (string, error) { return k.way, nil }

func (k *kept) Swap(_ context.Context, _, _, from, to string) (string, error) {
	if k.way == from {
		k.way = to
	}
	return k.way, nil
}

// command runs a command that may take two minutes, on a new worker.
func (g *slow) command(ctx context.Context, routes Routes) (got reply) {
	call := request(localSystem, "readFile", `{"path":"a"}`, "timeoutMs", 120_000.0)
	call.DeadlineMs = time.Now().Add(2 * time.Minute).UnixMilli()
	r := New(Config{Gateway: g, Access: access{owner: Enrollment{UserID: "alice"}}, Host: new(passed), Routes: routes})
	got.err = r.ExecuteTool(ctx, call, func(event *agentruntimev1.ExecuteToolEvent) error { got.events = append(got.events, event); return nil })
	return got
}

// The answer of a device used to lie around until the next question, which came
// up to two seconds later.
func TestResultOfALongCommandComesAtOnce(t *testing.T) {
	for _, took := range []time.Duration{29 * time.Second, 30*time.Second + 100*time.Millisecond, 45 * time.Second, 55*time.Second + time.Millisecond, 100 * time.Second} {
		t.Run(took.String(), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				g, began := works(took), time.Now()
				expect(t, g.command(t.Context(), new(kept)), "built", true, "")
				if late := time.Since(began) - took; late > 10*time.Millisecond {
					t.Errorf("came %s after the end", late)
				}
				if g.dispatched != 1 || len(g.asked) > 4 {
					t.Errorf("sent %d times and asked %d times", g.dispatched, len(g.asked))
				}
			})
		})
	}
}

// A gateway or a Worker from before this answers at once, and must not be asked
// more often for it than it was.
func TestGatewayThatCannotWait(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const took = 100 * time.Second
		g, began := works(took), time.Now()
		g.deaf = true
		expect(t, g.command(t.Context(), new(kept)), "built", true, "")
		if late := time.Since(began) - took; late > mostWait {
			t.Errorf("came %s after the end", late)
		}
		least := leastWait
		for i := 1; i < len(g.asked); i++ {
			if after := g.asked[i].Sub(g.asked[i-1]); after < least {
				t.Fatalf("question %d came after %s", i, after)
			}
			least = min(least*3/2, mostWait)
		}
		if g.dispatched != 1 || len(g.asked) < 30 {
			t.Errorf("sent %d times and asked %d times", g.dispatched, len(g.asked))
		}
	})
}

// A connection that breaks early each time is no reason to hurry either.
func TestWaitThatBreaks(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := works(100 * time.Second)
		g.broken = 100 * time.Millisecond
		expect(t, g.command(t.Context(), new(kept)), "built", true, "")
		if g.dispatched != 1 || len(g.asked) > 45 {
			t.Errorf("sent %d times and asked %d times", g.dispatched, len(g.asked))
		}
	})
}

func TestStopWhileTheGatewayWaits(t *testing.T) {
	for name, one := range map[string]struct {
		cause   error
		cancels int
	}{"stop": {engine.ErrStopped, 1}, "the worker leaves": {errors.New("the worker leaves"), 0}} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				g := works(100 * time.Second)
				ctx, stop := context.WithCancelCause(t.Context())
				began := time.Now()
				time.AfterFunc(41*time.Second, func() { stop(one.cause) })
				got := g.command(ctx, new(kept))
				if got.err == nil || errors.Is(got.err, engine.ErrStopped) != (one.cancels > 0) || got.result() != nil {
					t.Error(got)
				}
				if took := time.Since(began); took != 41*time.Second || g.dispatched != 1 || g.cancelled != one.cancels {
					t.Errorf("left after %s, sent %d times, cancelled %d times", took, g.dispatched, g.cancelled)
				}
			})
		})
	}
}

// The next worker asks for the call that the device already has.
func TestTakeoverWhileTheGatewayWaits(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const took = 47*time.Second + 300*time.Millisecond
		g, routes, began := works(took), new(kept), time.Now()
		ctx, leave := context.WithTimeout(t.Context(), 40*time.Second)
		defer leave()
		if left := g.command(ctx, routes); left.err == nil || left.result() != nil {
			t.Fatal(left)
		}
		g.asked = nil
		expect(t, g.command(t.Context(), routes), "built", true, "")
		if late := time.Since(began) - took; late > 10*time.Millisecond || g.dispatched != 1 || len(g.asked) != 1 {
			t.Errorf("came %s after the end, sent %d times, asked %d times", late, g.dispatched, len(g.asked))
		}
	})
}

// The time of the call ends as before while the gateway waits.
func TestTimeoutWhileTheGatewayWaits(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g, began := works(time.Hour), time.Now()
		expect(t, g.command(t.Context(), new(kept)), timedOut(120_000).Get("content").(string), false, "TIMEOUT")
		if took := time.Since(began); took != 2*time.Minute || g.dispatched != 1 {
			t.Errorf("gave up after %s, sent %d times", took, g.dispatched)
		}
	})
}
