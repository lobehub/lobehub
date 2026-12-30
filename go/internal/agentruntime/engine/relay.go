package engine

import (
	"context"
	"errors"
	"fmt"
	"time"

	"connectrpc.com/connect"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/internal/agentruntime/state"
	"github.com/lobehub/lobehub/go/internal/agentruntime/store"
	"github.com/lobehub/lobehub/go/pkg/js"
	"github.com/lobehub/lobehub/go/pkg/modelruntime"
)

// Some models are only reached from a device of the user, such as one that runs
// on it. The host has the device call them. The rest of the turn is the same.

const forClient = "waiting_for_client"

// clientWait is a model call that waits for a client of the user.
type clientWait struct {
	Call string `json:"call"`
	// Until is when the turn gives up, Expired the error it ends with then.
	Until   int64  `json:"until"`
	Expired object `json:"expired"`
	// Ready is set once a client takes the call.
	Ready bool `json:"ready,omitempty"`
}

// hostGoneError says that the host left a call without an outcome: one that it
// relayed, or one through its model gateway. The model did not fail, so this is
// no attempt.
type hostGoneError struct {
	err error
	// answering is set when a device had begun to answer, or the gateway had the
	// request. It costs something to send such a call again.
	answering bool
	gateway   bool
}

// GatewayGone is the error of a request without an outcome because the
// connection to the model gateway failed. Sent says that the gateway had the
// request, so that it may have asked a vendor. The cause goes into the log.
func GatewayGone(sent bool, cause error) error {
	return &hostGoneError{err: cause, answering: sent, gateway: true}
}

// GatewayLeft reports whether an error is such a one, and whether the gateway
// had the request.
func GatewayLeft(err error) (sent, gone bool) {
	var left *hostGoneError
	if !errors.As(err, &left) || !left.gateway {
		return false, false
	}
	return left.answering, true
}

func (e *hostGoneError) Error() string {
	if e.gateway {
		return e.Kind()
	}
	if e.err == nil {
		return "the host ended a relayed call without its outcome"
	}
	return "the host left a relayed call: " + e.err.Error()
}

// Kind names it for a log. What a device sent can be part of the error.
func (e *hostGoneError) Kind() string {
	switch {
	case e.gateway && e.answering:
		return "model gateway gone: " + e.err.Error()
	case e.gateway:
		return "model gateway not reached: " + e.err.Error()
	case e.err == nil:
		return "no outcome"
	}
	return connect.CodeOf(e.err).String()
}

// mostBrokenOff is how many answers in a row the host may break off. The model
// starts over each time, so what follows counts as an attempt of it.
const mostBrokenOff = 5

// goesAgain reports whether a call that the host left goes out again as if it
// had never been made. A device is waited for, however long its host is not
// there. The gateway may be away for as long as a host that runs a tool.
func (t *turn) goesAgain(gone *hostGoneError) bool {
	switch {
	case gone.answering:
		t.AwaySince = 0
		if t.BrokenOff >= mostBrokenOff {
			return false
		}
		t.BrokenOff++
	case gone.gateway && t.AwaySince == 0:
		t.AwaySince = t.millis()
	case gone.gateway:
		return t.millis()-t.AwaySince <= t.Outage.Milliseconds()
	}
	return true
}

// failed is what it is as an error of the model.
func (e *hostGoneError) failed() error {
	switch {
	case e.gateway && e.answering:
		return gatewayFailed(fmt.Sprintf("The connection to LobeHub's model gateway broke off %d times in a row", mostBrokenOff+1))
	case e.gateway:
		return gatewayAway()
	}
	return &modelruntime.Failure{Name: "Error", Message: "The connection to the device that runs the model broke off"}
}

func gatewayAway() *modelruntime.Failure {
	return gatewayFailed("LobeHub's model gateway could not be reached")
}

func gatewayFailed(message string) *modelruntime.Failure {
	const kind = "ProviderNetworkError"
	return &modelruntime.Failure{Type: kind, Name: "Error", Message: message, Thrown: true, Detail: js.Obj(
		"error", js.Obj("message", message), "errorType", kind, "provider", "lobehub",
	)}
}

// noClientError is a call that nobody took, but somebody still can.
type noClientError struct {
	*modelruntime.Failure
	wait *agentruntimev1.ClientWait
}

func (e *noClientError) Unwrap() error { return e.Failure }

// askedNobody reports a call that ended before anybody was asked.
func askedNobody(failed *modelruntime.Failure) bool {
	return failed.Type == "ClientLlmExecutorUnavailable" && str(obj(failed.Detail.Get("error")).Get("reason")) == "no_executor"
}

// relays reports whether a device answers the requests of this route.
func relays(route *agentruntimev1.ModelRoute) bool { return route.GetRelay() != nil }

// caller is what sends a request. The relay reads the turn here and not while
// the request is out.
func (t *turn) caller(request *Request) func(context.Context, *Request, func(modelruntime.Event) error) (*modelruntime.Completion, error) {
	if t.Recorded || !relays(request.Route) {
		return t.Models.Call
	}
	route := request.Route
	relayed := &agentruntimev1.RelayModelCallRequest{
		CallId: t.Call.Relay, PreviousCallId: t.Call.Previous, TurnId: t.id, Scope: t.plan.start.GetScope(), Epoch: t.claim.Epoch,
		StepIndex: uint32(max(t.Steps-1, 0)), Attempt: uint32(request.Attempt), AssistantMessageId: t.Answer,
		Provider: route.GetProvider(), RuntimeProvider: route.GetRelay().GetRuntimeProvider(), Model: str(request.Payload.Get("model")),
		PayloadJson: string(js.Stringify(request.Payload)), LlmExecutorJson: t.executing(), Summary: request.Summary, WaitUntilMs: t.WaitUntil,
	}
	return func(ctx context.Context, request *Request, emit func(modelruntime.Event) error) (*modelruntime.Completion, error) {
		if request.Sent != nil {
			request.Sent([]byte(relayed.GetPayloadJson()))
		}
		return t.relay(ctx, request, relayed, emit)
	}
}

// executing is the client that runs the models of the turn, as it declared
// itself.
func (t *turn) executing() string { return orElse(t.Executor, t.plan.start.GetLlmExecutorJson()) }

// relay has a device call the model. It runs beside the turn.
func (t *turn) relay(ctx context.Context, request *Request, relayed *agentruntimev1.RelayModelCallRequest, emit func(modelruntime.Event) error) (*modelruntime.Completion, error) {
	reply := modelruntime.NewRelayed(relayed.GetModel(), modelruntime.ReadOptions{
		StartedAt: request.StartedAt, Provider: relayed.GetProvider(), Model: request.Model, Attempt: request.Attempt, MaxAttempts: request.MaxAttempts, Now: t.Now,
	})
	var outcome error
	over, answering := false, false
	err := t.Host.RelayModelCall(ctx, relayed, func(event *agentruntimev1.RelayModelCallEvent) error {
		switch kind := event.GetKind().(type) {
		case *agentruntimev1.RelayModelCallEvent_Chunks:
			for _, chunk := range kind.Chunks.GetChunks() {
				answering = true
				data, err := js.Parse(chunk.GetDataJson())
				if err != nil {
					return fmt.Errorf("a relayed chunk: %w", err)
				}
				next := modelruntime.Event{Type: chunk.GetType(), ID: chunk.GetId(), Data: data}
				if err = emit(next); err != nil {
					return err
				}
				if err = reply.Add(next); err != nil {
					return err
				}
			}
		case *agentruntimev1.RelayModelCallEvent_End:
			over, outcome = true, reply.Close(kind.End.GetUsageEstimated())
		case *agentruntimev1.RelayModelCallEvent_Failed:
			var err error
			over, outcome = true, nil
			if outcome, err = relayFailure(kind.Failed); err != nil {
				return err
			}
		}
		return nil
	})
	var known *modelruntime.Failure
	switch {
	case ctx.Err() != nil:
		return reply.Completion(), ctx.Err()
	case over:
		return reply.Completion(), outcome
	case errors.As(err, &known):
		return reply.Completion(), err
	case err != nil && refusedForGood(err):
		return nil, &failure{thrown("Error", "LobeHub refused the model call: "+err.Error())}
	}
	return reply.Completion(), &hostGoneError{err: err, answering: answering}
}

// relayFailure is what the host says went wrong. The second error is about the
// message itself.
func relayFailure(failed *agentruntimev1.RelayFailed) (failure, unread error) {
	detail, err := parseObject(failed.GetErrorJson(), "the error of a relayed call")
	if err != nil {
		return nil, err
	}
	out := &modelruntime.Failure{Type: str(detail.Get("errorType")), Name: "Error", Message: str(detail.Get("errorType")), Detail: detail, Thrown: true}
	if failed.GetWait() == nil {
		return out, nil
	}
	return &noClientError{out, failed.GetWait()}, nil
}

// name gives the next model request its identity. The one it takes the place of
// may still run on a device.
func (t *turn) name(route *agentruntimev1.ModelRoute, model llmCall, attempt int) *llmCall {
	next := model
	if relays(route) {
		if last := t.Call; last != nil {
			next.Previous = last.Relay
		}
		next.Relay = fmt.Sprintf("%s:%d:%s:%d", t.id, max(t.Steps-1, 0), next.ID, attempt)
	}
	return &next
}

// The pauses before a host that is away is asked again.
const (
	firstAway = 100 * time.Millisecond
	mostAway  = 5 * time.Second
)

// hostAway waits before a call goes out again that the host left.
func (t *turn) hostAway(ctx context.Context, wait *time.Duration, gone error) error {
	t.log.Warn("a model call goes out again", "error", modelruntime.Brief(gone))
	if t.leaving() {
		return t.handOver(ctx)
	}
	err := t.pause(ctx, *wait)
	*wait = min(2**wait, mostAway)
	return err
}

// waitForClient gives the turn up until a client of the user can call the
// model. The request is no step and no attempt: it goes out again as it was.
func (t *turn) waitForClient(ctx context.Context, missing *noClientError) error {
	expired, err := parseObject(missing.wait.GetExpiredErrorJson(), "the error of a wait")
	if err != nil {
		return err
	}
	notice, err := parseObject(missing.wait.GetNoticeJson(), "the notice of a wait")
	if err != nil {
		return err
	}
	t.countCall(nil, t.Failed)
	if t.amend.Model != nil {
		// Another model was chosen in the meantime.
		t.WaitUntil, t.Call, t.Failed = 0, nil, 0
		t.happened(modelStep, js.Obj("error", errorOf(missing), "type", "error"))
		return t.save(ctx, false)
	}
	t.Waiting = &waiting{ID: t.NewID(), Status: forClient, Since: t.millis(), Client: &clientWait{
		Call: t.Call.Relay, Until: missing.wait.GetExpiresAtMs(), Expired: expired,
	}}
	t.WaitUntil, t.Call, t.Failed = t.Waiting.Client.Until, nil, 0
	t.happened(modelStep, js.Obj("error", errorOf(missing), "type", "error"))
	t.reportEnd(forClient)
	row := &store.Answer{ID: t.Answer, Error: rawOf(notice)}
	if t.partial != nil {
		// Only people see it. The next request does not.
		message := cutShort(t.partial)
		content := t.partial.Content
		row.Content, row.Reasoning, row.Metadata = &content, rawOf(message.Get("reasoning")), rawOf(message.Get("metadata"))
	}
	t.write(write{Answer: row})
	return t.enter(ctx)
}

// awaitClient decides about a wait whenever something arrives, or its time is
// over.
func (t *turn) awaitClient(ctx context.Context) error {
	switch w := t.Waiting.Client; {
	case w.Ready, t.amend.Model != nil:
		if t.amend.Model != nil {
			// The wait was for the model before.
			t.WaitUntil = 0
		}
		t.write(write{Answer: &store.Answer{ID: t.Answer}})
		t.resumed()
		return t.save(ctx, false)
	case t.millis() >= w.Until:
		// A client that came at the last moment is heard first.
		if err := t.save(ctx, true); err != nil {
			if errors.Is(err, state.ErrAhead) {
				return nil
			}
			return err
		}
		return &failure{w.Expired}
	}
	return t.enter(ctx)
}

// cutShort is an answer of a device that broke off, for people to read.
func cutShort(c *modelruntime.Completion) object {
	message := js.Obj("content", c.Content, "metadata", js.Obj("executionSite", "client", "interruptedMidStream", true))
	if c.Thinking != "" {
		message.Set("reasoning", js.Obj("content", c.Thinking))
	}
	return message
}
