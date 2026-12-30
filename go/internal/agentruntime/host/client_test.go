package host

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"

	agentruntimev1 "github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/agentruntime/v1/agentruntimev1connect"
)

type fake struct {
	model func(context.Context, *agentruntimev1.RelayModelCallRequest, *connect.ServerStream[agentruntimev1.RelayModelCallEvent]) error
	tool  func(context.Context, *agentruntimev1.ExecuteToolRequest, *connect.ServerStream[agentruntimev1.ExecuteToolEvent]) error
	event func(*agentruntimev1.TurnEvent) error
	seen  []string
}

func (f *fake) ExecuteTool(ctx context.Context, r *agentruntimev1.ExecuteToolRequest, s *connect.ServerStream[agentruntimev1.ExecuteToolEvent]) error {
	call, _ := connect.CallInfoForHandlerContext(ctx)
	f.seen = append(f.seen, call.RequestHeader().Get("Authorization"), call.Peer().Protocol)
	return f.tool(ctx, r, s)
}

func (f *fake) OnTurnEvent(ctx context.Context, r *agentruntimev1.TurnEvent) (*agentruntimev1.TurnEventAck, error) {
	call, _ := connect.CallInfoForHandlerContext(ctx)
	f.seen = append(f.seen, call.RequestHeader().Get("Authorization"))
	return &agentruntimev1.TurnEventAck{}, f.event(r)
}

func (f *fake) RelayModelCall(ctx context.Context, r *agentruntimev1.RelayModelCallRequest, s *connect.ServerStream[agentruntimev1.RelayModelCallEvent]) error {
	call, _ := connect.CallInfoForHandlerContext(ctx)
	f.seen = append(f.seen, call.RequestHeader().Get("Authorization"))
	return f.model(ctx, r, s)
}

func serve(t *testing.T, f *fake) *Client {
	mux := http.NewServeMux()
	path, handler := agentruntimev1connect.NewHostServiceHandler(f, connect.WithReadMaxBytes(most))
	mux.Handle("/rpc"+path, http.StripPrefix("/rpc", handler))
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return New(server.URL+"/rpc", "secret", nil)
}

func accepted() *agentruntimev1.ExecuteToolEvent {
	return &agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Accepted{Accepted: &agentruntimev1.Accepted{}}}
}

func TestEventsArriveWhileAToolRuns(t *testing.T) {
	read := make(chan struct{})
	large := strings.Repeat("x", 20<<20)
	f := &fake{tool: func(_ context.Context, r *agentruntimev1.ExecuteToolRequest, s *connect.ServerStream[agentruntimev1.ExecuteToolEvent]) error {
		if err := s.Send(accepted()); err != nil {
			return err
		}
		select {
		case <-read:
		case <-time.After(5 * time.Second):
			return errors.New("the first event was held back")
		}
		return s.Send(&agentruntimev1.ExecuteToolEvent{Kind: &agentruntimev1.ExecuteToolEvent_Result{Result: &agentruntimev1.ToolResult{Content: r.GetArgumentsJson()}}})
	}}
	var content string
	err := serve(t, f).ExecuteTool(t.Context(), &agentruntimev1.ExecuteToolRequest{ArgumentsJson: large}, func(e *agentruntimev1.ExecuteToolEvent) error {
		if e.GetAccepted() != nil {
			close(read)
		}
		content = e.GetResult().GetContent()
		return nil
	})
	if err != nil || content != large {
		t.Fatalf("%v, %d bytes", err, len(content))
	}
	if f.seen[0] != "Bearer secret" {
		t.Fatalf("authorization is %q", f.seen[0])
	}
}

// The host tells the device to stop once nobody listens any more.
func TestARelayedCallEndsWithItsReader(t *testing.T) {
	over := make(chan struct{})
	large := strings.Repeat("x", 20<<20)
	f := &fake{model: func(ctx context.Context, r *agentruntimev1.RelayModelCallRequest, s *connect.ServerStream[agentruntimev1.RelayModelCallEvent]) error {
		defer close(over)
		if err := s.Send(&agentruntimev1.RelayModelCallEvent{Kind: &agentruntimev1.RelayModelCallEvent_Chunks{Chunks: &agentruntimev1.RelayedChunks{Chunks: []*agentruntimev1.RelayedChunk{{Type: "text", DataJson: r.GetPayloadJson()}}}}}); err != nil {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(5 * time.Second):
			return errors.New("the connection stayed")
		}
	}}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	text, heard := "", ""
	c := serve(t, f)
	c.Called = func(method string, _ time.Duration, err error) { heard = method + " " + connect.CodeOf(err).String() }
	err := c.RelayModelCall(ctx, &agentruntimev1.RelayModelCallRequest{PayloadJson: large}, func(e *agentruntimev1.RelayModelCallEvent) error {
		text = e.GetChunks().GetChunks()[0].GetDataJson()
		cancel()
		return nil
	})
	<-over
	if connect.CodeOf(err) != connect.CodeCanceled || text != large || f.seen[0] != "Bearer secret" || heard != "RelayModelCall canceled" {
		t.Fatalf("%v, %d bytes, %v, %s", err, len(text), f.seen, heard)
	}
}

// A process that hangs keeps its connection open. A host that works says every
// now and then that the call goes on, however long the device thinks.
func TestAHostThatFallsSilent(t *testing.T) {
	for name, hangs := range map[string]bool{"hangs": true, "works": false} {
		t.Run(name, func(t *testing.T) {
			f := &fake{model: func(ctx context.Context, _ *agentruntimev1.RelayModelCallRequest, s *connect.ServerStream[agentruntimev1.RelayModelCallEvent]) error {
				for range 6 {
					if err := s.Send(&agentruntimev1.RelayModelCallEvent{Kind: &agentruntimev1.RelayModelCallEvent_Chunks{Chunks: &agentruntimev1.RelayedChunks{}}}); err != nil {
						return err
					}
					time.Sleep(100 * time.Millisecond)
				}
				if hangs {
					<-ctx.Done()
				}
				return nil
			}}
			c := serve(t, f)
			c.silence = 400 * time.Millisecond
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			events := 0
			err := c.RelayModelCall(ctx, &agentruntimev1.RelayModelCallRequest{}, func(*agentruntimev1.RelayModelCallEvent) error {
				events++
				return nil
			})
			if ctx.Err() != nil || events != 6 || hangs && connect.CodeOf(err) != connect.CodeUnavailable || !hangs && err != nil {
				t.Fatalf("%v after %d events, %v", err, events, ctx.Err())
			}
		})
	}
}

func TestErrorsKeepTheirMeaning(t *testing.T) {
	cut := &fake{tool: func(_ context.Context, _ *agentruntimev1.ExecuteToolRequest, s *connect.ServerStream[agentruntimev1.ExecuteToolEvent]) error {
		_ = s.Send(accepted())
		panic(http.ErrAbortHandler)
	}}
	refused := &fake{
		tool: func(context.Context, *agentruntimev1.ExecuteToolRequest, *connect.ServerStream[agentruntimev1.ExecuteToolEvent]) error {
			return connect.NewError(connect.CodeFailedPrecondition, errors.New("ended"))
		},
		event: func(*agentruntimev1.TurnEvent) error {
			return connect.NewError(connect.CodeNotFound, errors.New("no turn"))
		},
	}
	ignore := func(*agentruntimev1.ExecuteToolEvent) error { return nil }
	if err := serve(t, cut).ExecuteTool(t.Context(), &agentruntimev1.ExecuteToolRequest{}, ignore); connect.CodeOf(err) != connect.CodeUnavailable && connect.CodeOf(err) != connect.CodeInternal && connect.CodeOf(err) != connect.CodeUnknown {
		t.Fatalf("a cut connection reads as %v", err)
	}
	c := serve(t, refused)
	if err := c.ExecuteTool(t.Context(), &agentruntimev1.ExecuteToolRequest{}, ignore); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatal(err)
	}
	if err := c.OnTurnEvent(t.Context(), &agentruntimev1.TurnEvent{}); connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatal(err)
	}
	if err := New("http://127.0.0.1:1", "secret", nil).OnTurnEvent(t.Context(), &agentruntimev1.TurnEvent{}); connect.CodeOf(err) != connect.CodeUnavailable {
		t.Fatal(err)
	}
}
