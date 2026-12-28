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

	loopv1 "github.com/lobehub/lobehub/go/gen/lobehub/loop/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/loop/v1/loopv1connect"
)

type fake struct {
	tool  func(context.Context, *loopv1.ExecuteToolRequest, *connect.ServerStream[loopv1.ExecuteToolEvent]) error
	event func(*loopv1.TurnEvent) error
	seen  []string
}

func (f *fake) ExecuteTool(ctx context.Context, r *loopv1.ExecuteToolRequest, s *connect.ServerStream[loopv1.ExecuteToolEvent]) error {
	call, _ := connect.CallInfoForHandlerContext(ctx)
	f.seen = append(f.seen, call.RequestHeader().Get("Authorization"), call.Peer().Protocol)
	return f.tool(ctx, r, s)
}

func (f *fake) OnTurnEvent(ctx context.Context, r *loopv1.TurnEvent) (*loopv1.TurnEventAck, error) {
	call, _ := connect.CallInfoForHandlerContext(ctx)
	f.seen = append(f.seen, call.RequestHeader().Get("Authorization"))
	return &loopv1.TurnEventAck{}, f.event(r)
}

func serve(t *testing.T, f *fake) *Client {
	mux := http.NewServeMux()
	path, handler := loopv1connect.NewHostServiceHandler(f, connect.WithReadMaxBytes(most))
	mux.Handle("/rpc"+path, http.StripPrefix("/rpc", handler))
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return New(server.URL+"/rpc", "secret")
}

func accepted() *loopv1.ExecuteToolEvent {
	return &loopv1.ExecuteToolEvent{Kind: &loopv1.ExecuteToolEvent_Accepted{Accepted: &loopv1.Accepted{}}}
}

func TestEventsArriveWhileAToolRuns(t *testing.T) {
	read := make(chan struct{})
	large := strings.Repeat("x", 20<<20)
	f := &fake{tool: func(_ context.Context, r *loopv1.ExecuteToolRequest, s *connect.ServerStream[loopv1.ExecuteToolEvent]) error {
		if err := s.Send(accepted()); err != nil {
			return err
		}
		select {
		case <-read:
		case <-time.After(5 * time.Second):
			return errors.New("the first event was held back")
		}
		return s.Send(&loopv1.ExecuteToolEvent{Kind: &loopv1.ExecuteToolEvent_Result{Result: &loopv1.ToolResult{Content: r.GetArgumentsJson()}}})
	}}
	var content string
	err := serve(t, f).ExecuteTool(t.Context(), &loopv1.ExecuteToolRequest{ArgumentsJson: large}, func(e *loopv1.ExecuteToolEvent) error {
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

func TestErrorsKeepTheirMeaning(t *testing.T) {
	cut := &fake{tool: func(_ context.Context, _ *loopv1.ExecuteToolRequest, s *connect.ServerStream[loopv1.ExecuteToolEvent]) error {
		_ = s.Send(accepted())
		panic(http.ErrAbortHandler)
	}}
	refused := &fake{
		tool: func(context.Context, *loopv1.ExecuteToolRequest, *connect.ServerStream[loopv1.ExecuteToolEvent]) error {
			return connect.NewError(connect.CodeFailedPrecondition, errors.New("ended"))
		},
		event: func(*loopv1.TurnEvent) error { return connect.NewError(connect.CodeNotFound, errors.New("no turn")) },
	}
	ignore := func(*loopv1.ExecuteToolEvent) error { return nil }
	if err := serve(t, cut).ExecuteTool(t.Context(), &loopv1.ExecuteToolRequest{}, ignore); connect.CodeOf(err) != connect.CodeUnavailable && connect.CodeOf(err) != connect.CodeInternal && connect.CodeOf(err) != connect.CodeUnknown {
		t.Fatalf("a cut connection reads as %v", err)
	}
	c := serve(t, refused)
	if err := c.ExecuteTool(t.Context(), &loopv1.ExecuteToolRequest{}, ignore); connect.CodeOf(err) != connect.CodeFailedPrecondition {
		t.Fatal(err)
	}
	if err := c.OnTurnEvent(t.Context(), &loopv1.TurnEvent{}); connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatal(err)
	}
	if err := New("http://127.0.0.1:1", "secret").OnTurnEvent(t.Context(), &loopv1.TurnEvent{}); connect.CodeOf(err) != connect.CodeUnavailable {
		t.Fatal(err)
	}
}
