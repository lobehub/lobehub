package devicetool

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"connectrpc.com/connect"

	"github.com/lobehub/lobehub/go/agent/js"
	loopv1 "github.com/lobehub/lobehub/go/gen/lobehub/loop/v1"
)

// parked is what a waiting command needs to go on.
type parked struct {
	Owner Enrollment `json:"owner"`
	// Card is the state of the row while the command runs.
	Card *js.Object `json:"card"`
	// Began is when the wait started, and Wait the time until the next look.
	Began int64         `json:"began"`
	Wait  time.Duration `json:"wait"`
}

// waiting is the card of a command that the run waits for, after the call itself
// took this many milliseconds.
func (f *facts) waiting(shell string, state *js.Object, waited, now float64) *js.Object {
	limit := any(js.Undefined)
	if most := f.device.Get("resultMaxLength"); js.Truthy(most) {
		limit = most
	}
	card := js.Obj("asyncShell", js.Obj(
		"archive", js.Obj(
			"agentId", f.scope.GetAgentId(), "canReadArchive", slices.Contains(texts(f.device.Get("enabledToolIds")), documents),
			"maxLength", limit, "topicId", f.scope.GetTopicId(), "workspaceId", present(f.scope.GetWorkspaceId()),
		),
		"commandId", shell, "operationId", f.turn, "startedAt", js.ISOString(now), "timeoutMs", float64(shellTime), "waitedMs", waited,
	))
	if task := state.Get("backgroundTask"); js.Truthy(task) {
		card.Set("backgroundTask", task)
	}
	return card.Set("status", "pending")
}

// park lets the run wait for the end of a command without holding the line.
func (c *call) park(shell string, state *js.Object, owner Enrollment) *loopv1.ExecuteToolEvent {
	now := time.Now()
	p := &parked{Owner: owner, Card: c.waiting(shell, state, float64(now.Sub(c.began).Milliseconds()), millis(now)), Began: now.UnixMilli(), Wait: time.Second}
	event := p.event(now)
	event.GetDeferred().RequestJson = string(js.Stringify(js.Obj("state", p.Card)))
	return event
}

func (p *parked) event(now time.Time) *loopv1.ExecuteToolEvent {
	next := min(now.Add(p.Wait).UnixMilli(), p.Began+shellTime)
	p.Wait = min(2*p.Wait, mostCheck)
	continuation, err := json.Marshal(p)
	if err != nil {
		panic(err) // Every part was read from JSON.
	}
	return &loopv1.ExecuteToolEvent{Kind: &loopv1.ExecuteToolEvent_Deferred{Deferred: &loopv1.Deferred{
		Reason: "remote", Continuation: continuation, NextCheckMs: next,
	}}}
}

// readParked returns nil for a call that waits at the host.
func readParked(continuation []byte) *parked {
	p := &parked{}
	if json.Unmarshal(continuation, p) != nil || p.Card == nil {
		return nil
	}
	return p
}

// goOn looks whether a parked command ended.
func (c *call) goOn(ctx context.Context, p *parked, receive func(*loopv1.ExecuteToolEvent) error) error {
	if c.Gateway == nil {
		return connect.NewError(connect.CodeUnavailable, errors.New("this worker does not reach the device that runs the command"))
	}
	var answer *js.Object
	result, err := c.Gateway.Probe(ctx, c.name(p.Owner))
	if err == nil && result.Status == "completed" {
		body, _ := js.Parse(string(result.Result))
		answer = js.AsObject(body)
		c.took = answer.Get("executionTimeMs")
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	now := time.Now()
	if answer == nil && now.UnixMilli() < p.Began+shellTime {
		return receive(p.event(now))
	}
	ended := endShell(p.Card, answer, millis(now))
	return receive(c.event(ended.With("content", c.fit(ctx, js.AsString(ended.Get("content")))), js.Obj()))
}
