package engine

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// relaying is a request to a model that only a device of the user reaches.
func (w *world) relaying() *agentruntimev1.StartRequest {
	w.t.Helper()
	w.replies = []reply{func(context.Context, *Request) (*completion, error) {
		return nil, errors.New("the worker asked the model itself")
	}}
	r := w.request()
	r.Route.Relay, r.LlmExecutorJson = &agentruntimev1.Relay{RuntimeProvider: "ollama"}, `{"clientId":"tab"}`
	return r
}

func chunks(pairs ...string) *agentruntimev1.RelayModelCallEvent {
	out := &agentruntimev1.RelayedChunks{}
	for i := 0; i < len(pairs); i += 2 {
		out.Chunks = append(out.Chunks, &agentruntimev1.RelayedChunk{Type: pairs[i], DataJson: pairs[i+1]})
	}
	return &agentruntimev1.RelayModelCallEvent{Kind: &agentruntimev1.RelayModelCallEvent_Chunks{Chunks: out}}
}

func relayEnd(estimated bool) *agentruntimev1.RelayModelCallEvent {
	return &agentruntimev1.RelayModelCallEvent{Kind: &agentruntimev1.RelayModelCallEvent_End{End: &agentruntimev1.RelayedEnd{UsageEstimated: estimated}}}
}

func relayFailed(kind, detail string, wait *agentruntimev1.ClientWait) *agentruntimev1.RelayModelCallEvent {
	return &agentruntimev1.RelayModelCallEvent{Kind: &agentruntimev1.RelayModelCallEvent_Failed{Failed: &agentruntimev1.RelayFailed{
		ErrorJson: fmt.Sprintf(`{"error":%s,"errorType":%q,"provider":"p"}`, detail, kind), Wait: wait,
	}}}
}

// device answers with these events.
func device(events ...*agentruntimev1.RelayModelCallEvent) relayed {
	return func(_ context.Context, _ *agentruntimev1.RelayModelCallRequest, receive func(*agentruntimev1.RelayModelCallEvent) error) error {
		for _, event := range events {
			if err := receive(event); err != nil {
				return err
			}
		}
		return nil
	}
}

const usage = `{"cost":0,"totalInputTokens":10,"totalOutputTokens":5,"totalTokens":15}`

func deviceSays(text string) relayed {
	return device(chunks("text", string(js.Stringify(text)), "usage", usage, "stop", `"stop"`), relayEnd(false))
}

func noClient(wait time.Duration) *agentruntimev1.RelayModelCallEvent {
	return relayFailed("ClientLlmExecutorUnavailable", `{"reason":"not_delivered","recoverable":true}`, &agentruntimev1.ClientWait{
		ExpiresAtMs:      time.Now().Add(wait).UnixMilli(),
		NoticeJson:       `{"type":"ClientLlmExecutorUnavailable","message":"Waiting","body":{"waitingForClient":true}}`,
		ExpiredErrorJson: `{"error":{"reason":"wait_timeout","recoverable":true},"errorType":"ClientLlmExecutorUnavailable","provider":"p"}`,
	})
}

func (w *world) ready(call string) state.Status {
	w.t.Helper()
	return w.try(&agentruntimev1.SignalRequest{SignalId: "client:" + call, Kind: &agentruntimev1.SignalRequest_ClientReady{
		ClientReady: &agentruntimev1.ClientReady{CallId: call, LlmExecutorJson: `{"clientId":"other"}`},
	}})
}

func (w *world) waitsForClient() {
	w.t.Helper()
	event(w, func(e *agentruntimev1.TurnEvent) *agentruntimev1.Parked {
		if e.GetParked().GetStatus() == "waiting_for_client" {
			return e.GetParked()
		}
		return nil
	})
}

func TestADeviceOfTheUserAnswers(t *testing.T) {
	w := newWorld(t)
	w.devices = []relayed{
		device(chunks("reasoning", `"hm"`), chunks(),
			chunks("tool_calls", `[{"id":"c1","index":0,"type":"function","function":{"name":"files____read____builtin","arguments":"{\"path\":"}}]`),
			chunks("tool_calls", `[{"index":0,"function":{"arguments":"\"a\"}"}}]`, "usage", usage, "stop", `"tool_calls"`), relayEnd(true)),
		deviceSays("done"),
	}
	w.tools["read"] = gives("x")
	w.start(w.relaying())
	w.engine()
	w.finished("done", "done")
	first, second := w.relays[0], w.relays[1]
	w.equal(first.GetLlmExecutorJson(), `{"clientId":"tab"}`)
	w.equal([]any{first.GetTurnId(), first.GetProvider(), first.GetRuntimeProvider(), first.GetModel(), first.GetAttempt(), first.GetStepIndex(), first.GetAssistantMessageId(), first.GetPreviousCallId()},
		[]any{"op", "p", "ollama", "m", 1, 0, "a1", ""})
	w.equal(strings.HasPrefix(first.GetCallId(), "op:0:") && strings.HasSuffix(first.GetCallId(), ":1"), true)
	w.equal(second.GetStepIndex(), 2)
	w.equal(strings.HasPrefix(first.GetPayloadJson(), `{"messages":[{`), true)
	w.equal(w.calls[0].GetArgumentsJson(), `{"path":"a"}`)
	w.is(`{"site":"client","estimated":true,"reasoning":"hm"}`, `SELECT jsonb_build_object('site', metadata -> 'executionSite', 'estimated', metadata -> 'usageEstimated', 'reasoning', reasoning -> 'content') FROM messages WHERE id = 'a1'`)
	w.is(`{"c":"done","site":"client","estimated":null}`, `SELECT jsonb_build_object('c', content, 'site', metadata -> 'executionSite', 'estimated', metadata -> 'usageEstimated') FROM messages WHERE role = 'assistant' AND id <> 'a1'`)
	w.is(`2`, `SELECT to_jsonb(llm_calls) FROM agent_operations WHERE id = 'op'`)
}

// Clients that show the output of their own model drop what comes back.
func TestTextOfADeviceNamesItsCall(t *testing.T) {
	w := newWorld(t)
	w.devices = []relayed{deviceSays("hello")}
	w.start(w.relaying())
	w.engine()
	w.finished("done", "done")
	for _, u := range w.shown {
		if u.Kind == "stream_chunk" {
			w.equal(u.Relay, w.relays[0].GetCallId())
			return
		}
	}
	t.Fatal("no text was shown")
}

func TestTheErrorOfTheModelOnTheDevice(t *testing.T) {
	w := newWorld(t)
	w.devices = []relayed{device(chunks("error", `{"errorType":"InvalidProviderAPIKey","message":"no key","provider":"p"}`), relayEnd(false))}
	w.start(w.relaying())
	w.engine()
	w.finished("error", "error")
	w.equal(len(w.relays), 1)
	w.is(`"InvalidProviderAPIKey"`, `SELECT error -> 'type' FROM messages WHERE id = 'a1'`)
}

// A device that vanished is replaced twice, one that is slow to begin once.
// What the last one that wrote anything had written stays.
func TestADeviceThatVanishes(t *testing.T) {
	for kind, attempts := range map[string]int{"ClientLlmExecutorLost": 3, "ClientLlmTimeout": 2} {
		t.Run(kind, func(t *testing.T) {
			w := newWorld(t)
			w.quick = true
			detail := map[string]string{"ClientLlmExecutorLost": `{"reason":"idle"}`, "ClientLlmTimeout": `{"stage":"first_chunk"}`}[kind]
			w.devices = []relayed{device(chunks("text", `"half"`), relayFailed(kind, detail, nil)), device(relayFailed(kind, detail, nil))}
			w.start(w.relaying())
			w.engine()
			w.finished("error", "error")
			w.equal(len(w.relays), attempts)
			w.equal(w.relays[1].GetAttempt(), 2)
			w.equal(w.relays[1].GetCallId() != w.relays[0].GetCallId(), true)
			w.is(fmt.Sprintf(`{"c":"half","t":%q,"site":"client","cut":true}`, kind),
				`SELECT jsonb_build_object('c', content, 't', error -> 'type', 'site', metadata -> 'executionSite', 'cut', metadata -> 'interruptedMidStream') FROM messages WHERE id = 'a1'`)
		})
	}
}

// A call that waits is no step yet, and none was made as long as nobody could be asked.
func TestAWaitingCallIsNotCounted(t *testing.T) {
	for reason, calls := range map[string]int{"no_executor": 0, "not_delivered": 1} {
		for _, stops := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s, stopped %t", reason, stops), func(t *testing.T) {
				w := newWorld(t)
				gone := noClient(map[bool]time.Duration{true: time.Minute, false: 300 * time.Millisecond}[stops])
				gone.GetFailed().ErrorJson = strings.Replace(gone.GetFailed().ErrorJson, "not_delivered", reason, 1)
				w.devices = []relayed{device(gone)}
				w.start(w.relaying())
				w.engine()
				w.waitsForClient()
				counted := fmt.Sprintf(`{"steps":0,"calls":%d}`, calls)
				query := `SELECT jsonb_build_object('steps', step_count, 'calls', llm_calls) FROM agent_operations WHERE id = 'op'`
				if stops {
					w.is(counted, query)
					w.stop()
					w.finished("interrupted", "interrupted")
				} else {
					w.finished("error", "error")
				}
				w.is(counted, query)
			})
		}
	}
}

func TestACallWithoutAClientThatCannotWait(t *testing.T) {
	w := newWorld(t)
	w.devices = []relayed{device(relayFailed("ClientLlmExecutorUnavailable", `{"reason":"no_executor","recoverable":true}`, nil))}
	w.start(w.relaying())
	w.engine()
	w.finished("error", "error")
	w.is(`{"steps":1,"calls":0}`, `SELECT jsonb_build_object('steps', step_count, 'calls', llm_calls) FROM agent_operations WHERE id = 'op'`)
}

func TestATurnWaitsForAClient(t *testing.T) {
	w := newWorld(t)
	w.devices = []relayed{device(noClient(time.Minute)), deviceSays("hello")}
	w.start(w.relaying())
	w.engine()
	w.waitsForClient()
	w.is(`{"s":"waiting_for_client","steps":0}`, `SELECT jsonb_build_object('s', status, 'steps', step_count) FROM agent_operations WHERE id = 'op'`)
	w.is(`{"c":"...","w":true}`, `SELECT jsonb_build_object('c', content, 'w', error #> '{body,waitingForClient}') FROM messages WHERE id = 'a1'`)
	w.until("free slot", func() bool { return w.free() })

	w.equal(w.ready(w.relays[0].GetCallId()), state.Accepted)
	w.finished("done", "done")
	w.equal(len(w.relays), 2)
	w.equal(w.relays[1].GetLlmExecutorJson(), `{"clientId":"other"}`)
	w.equal(w.relays[1].GetPayloadJson() == w.relays[0].GetPayloadJson(), true)
	w.equal([]any{w.relays[1].GetAttempt(), w.relays[1].GetStepIndex(), w.relays[1].GetWaitUntilMs() > 0}, []any{1, 0, true})
	w.is(`{"c":"hello","e":null}`, `SELECT jsonb_build_object('c', content, 'e', error) FROM messages WHERE id = 'a1'`)
	w.is(`1`, `SELECT to_jsonb(step_count) FROM agent_operations WHERE id = 'op'`)
}

// Several windows come back at once. One of them gets the call.
func TestOneClientTakesTheWaitingCall(t *testing.T) {
	w := newWorld(t)
	w.devices = []relayed{device(noClient(time.Minute)), deviceSays("hello")}
	w.start(w.relaying())
	_, kill := w.engine()
	w.waitsForClient()
	kill()
	call := w.relays[0].GetCallId()
	w.equal(w.ready(call), state.Accepted)
	w.equal(w.ready(call) == state.Accepted, false)
	w.engine()
	w.finished("done", "done")
	w.equal(len(w.relays), 2)
}

func TestNobodyComes(t *testing.T) {
	w := newWorld(t)
	w.devices = []relayed{device(noClient(300 * time.Millisecond))}
	w.start(w.relaying())
	w.engine()
	w.finished("error", "error")
	w.equal(len(w.relays), 1)
	w.is(`{"t":"ClientLlmExecutorUnavailable","r":"wait_timeout","w":null}`,
		`SELECT jsonb_build_object('t', error -> 'type', 'r', error #> '{body,reason}', 'w', error #> '{body,waitingForClient}') FROM messages WHERE id = 'a1'`)
	late := w.ready(w.relays[0].GetCallId())
	w.equal(late == state.Ended || late == state.Missing, true)
}

func TestAWaitingTurnIsStopped(t *testing.T) {
	w := newWorld(t)
	w.devices = []relayed{device(noClient(time.Minute))}
	w.start(w.relaying())
	w.engine()
	w.waitsForClient()
	w.signal("stop", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{Reason: "user"}}})
	w.finished("interrupted", "interrupted")
	w.equal(len(w.relays), 1)
	w.is(`null`, `SELECT error FROM messages WHERE id = 'a1'`)
}

// Whoever takes the turn over names the call of the worker that is gone.
func TestAnotherWorkerAsksAgain(t *testing.T) {
	w := newWorld(t)
	reached := make(chan struct{})
	w.devices = []relayed{func(ctx context.Context, _ *agentruntimev1.RelayModelCallRequest, receive func(*agentruntimev1.RelayModelCallEvent) error) error {
		_ = receive(chunks("text", `"late"`))
		close(reached)
		<-ctx.Done()
		return ctx.Err()
	}, deviceSays("hello")}
	w.start(w.relaying())
	_, kill := w.engine()
	<-reached
	kill()
	w.engine()
	w.finished("done", "done")
	w.equal(w.relays[1].GetPreviousCallId(), w.relays[0].GetCallId())
	w.equal(w.relays[1].GetCallId() != w.relays[0].GetCallId(), true)
	w.equal(w.relays[1].GetAttempt(), 1)
	w.is(`"hello"`, `SELECT content FROM messages WHERE id = 'a1'`)
}

// away leaves a call without its outcome, as a host does that is replaced.
func away(gone error, events ...*agentruntimev1.RelayModelCallEvent) relayed {
	return func(ctx context.Context, r *agentruntimev1.RelayModelCallRequest, receive func(*agentruntimev1.RelayModelCallEvent) error) error {
		_ = device(events...)(ctx, r, receive)
		return gone
	}
}

var errGone = connect.NewError(connect.CodeUnavailable, errors.New("gone"))

func (w *world) attempts() (out []uint32) {
	for _, r := range w.relays {
		out = append(out, r.GetAttempt())
	}
	return out
}

// The host can go away as often as it is replaced. A call that says nothing but
// that it goes on has cost the device nothing yet.
func TestTheHostGoesAway(t *testing.T) {
	for name, one := range map[string]struct {
		times int
		away  relayed
	}{
		"broken":            {5, away(errGone, chunks("text", `"half"`))},
		"cut short":         {5, away(nil, chunks("text", `"half"`))},
		"before it answers": {20, away(errGone, chunks())},
		"not there":         {20, away(errGone)},
	} {
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			w.quick = true
			w.devices = append(slices.Repeat([]relayed{one.away}, one.times), deviceSays("hello"))
			w.start(w.relaying())
			w.engine()
			w.finished("done", "done")
			w.equal(w.relays[one.times].GetPreviousCallId(), w.relays[one.times-1].GetCallId())
			w.equal(w.attempts(), slices.Repeat([]uint32{1}, one.times+1))
			w.is(`"hello"`, `SELECT content FROM messages WHERE id = 'a1'`)
		})
	}
}

// A device that starts over again and again is not asked forever, whichever
// worker counts.
func TestTheHostKeepsBreakingOff(t *testing.T) {
	for _, moves := range []bool{false, true} {
		t.Run(fmt.Sprintf("another worker %t", moves), func(t *testing.T) {
			w := newWorld(t)
			w.quick = true
			half := away(errGone, chunks("text", `"half"`))
			want := []uint32{1, 1, 1, 1, 1, 1, 2, 3, 4, 5, 6}
			w.devices = []relayed{half}
			reached := make(chan struct{})
			if moves {
				// The call of a worker that dies does not count.
				want = append([]uint32{1}, want...)
				w.devices = []relayed{half, half, half, func(ctx context.Context, _ *agentruntimev1.RelayModelCallRequest, _ func(*agentruntimev1.RelayModelCallEvent) error) error {
					close(reached)
					<-ctx.Done()
					return ctx.Err()
				}, half}
			}
			w.start(w.relaying())
			_, kill := w.engine()
			if moves {
				<-reached
				kill()
				w.engine()
			}
			w.finished("error", "error")
			w.equal(w.attempts(), want)
			w.is(`{"body":{"name":"Error"},"message":"The connection to the device that runs the model broke off","type":500}`, `SELECT error FROM messages WHERE id = 'a1'`)
		})
	}
}

func TestAnAnswerForgivesAHost(t *testing.T) {
	w := newWorld(t)
	w.quick = true
	w.tools["read"] = gives("x")
	half := slices.Repeat([]relayed{away(errGone, chunks("text", `"half"`))}, 5)
	w.devices = slices.Concat(half, []relayed{
		device(chunks("tool_calls", `[{"id":"c1","index":0,"type":"function","function":{"name":"files____read____builtin","arguments":"{}"}}]`), relayEnd(false)),
	}, half, []relayed{deviceSays("done")})
	w.start(w.relaying())
	w.engine()
	w.finished("done", "done")
	w.equal(w.attempts(), slices.Repeat([]uint32{1}, 12))
}

// A summary that keeps breaking off is given up like one that failed.
func TestASummaryKeepsBreakingOff(t *testing.T) {
	w := newWorld(t)
	w.quick = true
	r := w.long(says("unused"))
	r.Route.Relay = &agentruntimev1.Relay{RuntimeProvider: "ollama"}
	r.Compression.SummaryRoute.Relay = r.Route.Relay
	w.devices = []relayed{func(ctx context.Context, r *agentruntimev1.RelayModelCallRequest, receive func(*agentruntimev1.RelayModelCallEvent) error) error {
		if r.GetSummary() {
			return away(errGone, chunks("text", `"half"`))(ctx, r, receive)
		}
		return deviceSays("hello")(ctx, r, receive)
	}}
	w.start(r)
	w.engine()
	w.finished("done", "done")
	last := len(w.relays) - 1
	w.equal([]bool{last > 5, w.relays[last-1].GetSummary(), w.relays[last].GetSummary()}, []bool{true, true, false})
}

func TestStoppingARelayedCall(t *testing.T) {
	w := newWorld(t)
	ended := make(chan struct{})
	w.devices = []relayed{func(ctx context.Context, _ *agentruntimev1.RelayModelCallRequest, receive func(*agentruntimev1.RelayModelCallEvent) error) error {
		_ = receive(chunks("text", `"so far"`))
		w.signal("stop", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Stop{Stop: &agentruntimev1.Stop{Reason: "user"}}})
		<-ctx.Done()
		close(ended)
		return ctx.Err()
	}}
	w.start(w.relaying())
	w.engine()
	w.finished("interrupted", "interrupted")
	<-ended
	w.is(`{"c":"so far","site":"client","cut":true}`, `SELECT jsonb_build_object('c', content, 'site', metadata -> 'executionSite', 'cut', metadata -> 'interruptedMidStream') FROM messages WHERE id = 'a1'`)
}

func TestAHostThatRefusesARelayedCall(t *testing.T) {
	w := newWorld(t)
	w.devices = []relayed{func(context.Context, *agentruntimev1.RelayModelCallRequest, func(*agentruntimev1.RelayModelCallEvent) error) error {
		return connect.NewError(connect.CodePermissionDenied, errors.New("not yours"))
	}}
	w.start(w.relaying())
	w.engine()
	w.finished("error", "error")
	w.equal(len(w.relays), 1)
}

// The next request goes where the new model is, whichever side that is.
func TestSwitchingToAndFromADevice(t *testing.T) {
	for _, toDevice := range []bool{true, false} {
		t.Run(fmt.Sprint(toDevice), func(t *testing.T) {
			w := newWorld(t)
			r := w.relaying()
			next := &agentruntimev1.ModelRoute{Provider: "p2", Model: "m2", CardJson: `{"id":"m2","providerId":"p2"}`}
			if toDevice {
				r.Route.Relay, next.Relay = nil, &agentruntimev1.Relay{RuntimeProvider: "lmstudio"}
				w.replies = []reply{says("", `read {}`)}
				w.devices = []relayed{deviceSays("done")}
			} else {
				w.devices = []relayed{device(chunks("tool_calls", `[{"id":"c1","index":0,"type":"function","function":{"name":"files____read____builtin","arguments":"{}"}}]`), relayEnd(false))}
				w.replies = []reply{says("done")}
			}
			w.tools["read"] = func(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, receive func(*agentruntimev1.ExecuteToolEvent) error) error {
				w.signal("switch", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_SwitchModel{SwitchModel: &agentruntimev1.SwitchModel{Route: next}}})
				return gives("x")(ctx, r, receive)
			}
			w.start(r)
			w.engine()
			w.finished("done", "done")
			w.equal([]int{len(w.relays), len(w.requests)}, []int{1, 1})
			w.is(`{"m":"m2","site":`+map[bool]string{true: `"client"`, false: "null"}[toDevice]+`}`,
				`SELECT jsonb_build_object('m', model, 'site', metadata -> 'executionSite') FROM messages WHERE role = 'assistant' AND id <> 'a1'`)
		})
	}
}

// A message that arrives just when nobody takes the call does not break the
// turn off.
func TestAMessageArrivesBeforeTheWait(t *testing.T) {
	w := newWorld(t)
	w.devices = []relayed{func(ctx context.Context, r *agentruntimev1.RelayModelCallRequest, receive func(*agentruntimev1.RelayModelCallEvent) error) error {
		w.signal("steer", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Steer{Steer: &agentruntimev1.Steer{Id: "steer", Text: "more"}}})
		return device(noClient(time.Minute))(ctx, r, receive)
	}, deviceSays("hello")}
	w.start(w.relaying())
	w.engine()
	w.waitsForClient()
	w.equal(w.relays[0].GetEpoch(), uint64(1))
	w.equal(w.ready(w.relays[0].GetCallId()), state.Accepted)
	event(w, func(e *agentruntimev1.TurnEvent) *agentruntimev1.Finished { return e.GetFinished() })
	w.equal(w.relays[1].GetEpoch(), uint64(2))
}

// Whoever chooses another model does not want to wait for the first one. The
// choice may also arrive while the first is still being asked.
func TestSwitchingWhileNoClientIsThere(t *testing.T) {
	for _, toDevice := range []bool{true, false} {
		for _, asked := range []bool{true, false} {
			t.Run(fmt.Sprintf("to a device %t, still asked %t", toDevice, asked), func(t *testing.T) {
				w := newWorld(t)
				r := w.relaying()
				next := &agentruntimev1.ModelRoute{Provider: "p2", Model: "m2", CardJson: `{"id":"m2","providerId":"p2"}`}
				if toDevice {
					next.Relay = &agentruntimev1.Relay{RuntimeProvider: "lmstudio"}
				} else {
					w.replies = []reply{says("done")}
				}
				choose := func() {
					w.signal("switch", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_SwitchModel{SwitchModel: &agentruntimev1.SwitchModel{Route: next}}})
				}
				w.devices = []relayed{func(ctx context.Context, r *agentruntimev1.RelayModelCallRequest, receive func(*agentruntimev1.RelayModelCallEvent) error) error {
					if asked {
						choose()
						time.Sleep(200 * time.Millisecond) // The turn hears of it.
					}
					return device(noClient(time.Minute))(ctx, r, receive)
				}, deviceSays("done")}
				w.start(r)
				w.engine()
				if !asked {
					w.waitsForClient()
					w.until("free slot", func() bool { return w.free() })
					choose()
				}
				w.finished("done", "done")
				relays := 1
				if toDevice {
					relays = 2
					w.equal(w.relays[1].GetRuntimeProvider(), "lmstudio")
					// The time to wait begins anew with another model.
					w.equal(w.relays[1].GetWaitUntilMs(), 0)
				}
				w.equal(len(w.relays), relays)
				w.is(`{"m":"m2","c":"done","e":null}`, `SELECT jsonb_build_object('m', model, 'c', content, 'e', error) FROM messages WHERE id = 'a1'`)
			})
		}
	}
}

// History is summarized on the device as well. Without one the request goes
// out whole, and waits.
func TestADeviceSummarizes(t *testing.T) {
	for _, there := range []bool{true, false} {
		t.Run(fmt.Sprint(there), func(t *testing.T) {
			w := newWorld(t)
			r := w.long(says("unused"))
			r.Route.Relay = &agentruntimev1.Relay{RuntimeProvider: "ollama"}
			r.Compression.SummaryRoute.Relay = r.Route.Relay
			w.devices = []relayed{deviceSays("the summary"), deviceSays("hello")}
			if !there {
				gone := noClient(time.Minute)
				w.devices = []relayed{func(ctx context.Context, r *agentruntimev1.RelayModelCallRequest, receive func(*agentruntimev1.RelayModelCallEvent) error) error {
					if r.GetSummary() {
						return receive(relayFailed("ClientLlmExecutorUnavailable", `{"reason":"no_executor"}`, nil))
					}
					return receive(gone)
				}}
			}
			w.start(r)
			w.engine()
			if !there {
				w.waitsForClient()
				w.equal([]bool{w.relays[0].GetSummary(), w.relays[len(w.relays)-1].GetSummary()}, []bool{true, false})
				return
			}
			w.finished("done", "done")
			w.equal([]bool{w.relays[0].GetSummary(), w.relays[1].GetSummary()}, []bool{true, false})
			w.is(`"the summary"`, `SELECT content FROM message_groups`)
			w.equal(len(w.requests), 0)
		})
	}
}

// Whoever approves a call runs the models of what follows.
func TestADecisionBringsItsClient(t *testing.T) {
	w := newWorld(t)
	w.devices = []relayed{
		device(chunks("tool_calls", `[{"id":"c1","index":0,"type":"function","function":{"name":"files____remove____builtin","arguments":"{}"}}]`), relayEnd(false)),
		deviceSays("done"),
	}
	w.tools["remove"] = gives("removed")
	r := w.relaying()
	w.start(r)
	w.engine()
	card := event(w, (*agentruntimev1.TurnEvent).GetApprovalRequested).GetToolMessageIds()[0]
	w.signal("s", &agentruntimev1.SignalRequest{Kind: &agentruntimev1.SignalRequest_Decision{Decision: &agentruntimev1.Decision{
		Kind: "approve", ToolMessageId: card, ResolutionId: "r", Plan: &agentruntimev1.Plan{
			MaterialsJson: r.Context.MaterialsJson, Toolset: r.Toolset, Route: r.Route, LlmExecutorJson: `{"clientId":"phone"}`,
		},
	}}})
	w.finished("done", "done")
	w.equal(w.relays[1].GetLlmExecutorJson(), `{"clientId":"phone"}`)
}

// Every change of the database is a place where the worker can vanish.
func TestAWaitSurvivesItsWorker(t *testing.T) {
	for cut := 1; cut <= 10; cut++ {
		t.Run(fmt.Sprint(cut), func(t *testing.T) {
			w := newWorld(t)
			w.cut, w.revive = cut, true
			w.devices = []relayed{device(noClient(time.Minute)), deviceSays("hello")}
			var call string
			w.devices[0] = func(ctx context.Context, r *agentruntimev1.RelayModelCallRequest, receive func(*agentruntimev1.RelayModelCallEvent) error) error {
				call = r.GetCallId()
				return receive(noClient(time.Minute))
			}
			w.start(w.relaying())
			w.engine()
			w.waitsForClient()
			w.equal(w.ready(call), state.Accepted)
			w.finished("done", "done")
			w.is(`{"c":"hello","e":null}`, `SELECT jsonb_build_object('c', content, 'e', error) FROM messages WHERE id = 'a1'`)
			w.equal(len(w.relays), 2)
		})
	}
}

// A trace has the request that the device got, and the wait as a step of its
// own.
func TestTheTraceOfARelayedCall(t *testing.T) {
	w := newWorld(t)
	stored := w.record()
	w.devices = []relayed{device(noClient(time.Minute)), deviceSays("hello")}
	w.start(w.relaying())
	w.engine()
	w.waitsForClient()
	w.equal(w.ready(w.relays[0].GetCallId()), state.Accepted)
	w.finished("done", "done")
	trace := stored()
	// The last one is the end, as after any answer.
	w.equal(len(list(trace.Get("steps"))), 3)
	w.equal(at(trace, "steps", 0, "events", 0, "type"), "error")
	w.equal(at(trace, "steps", 0, "events", 0, "error", "type"), "ClientLlmExecutorUnavailable")
	w.equal(at(trace, "steps", 0, "turn", "llmCalls", 0, "status"), "failed")
	for i := range 2 {
		id := strings.Split(w.relays[i].GetCallId(), ":")[2]
		w.equal(bodyOf(trace, i, id), w.relays[i].GetPayloadJson())
	}
	w.equal(at(trace, "steps", 1, "content"), "hello")
}
