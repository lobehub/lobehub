// Package identity finds out who sent a request. It does not know how people
// sign in: it asks the main server, which decides as it does for tRPC
// (apps/server/src/services/goApi/host.ts).
package identity

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"connectrpc.com/connect"

	apiv1 "github.com/lobehub/lobehub/go/gen/lobehub/api/v1"
	"github.com/lobehub/lobehub/go/gen/lobehub/api/v1/apiv1connect"
	"github.com/lobehub/lobehub/go/pkg/shutdown"
)

const timeout = 10 * time.Second

// credentials are the headers that say who sent a request. The main server
// reads no others here.
var credentials = []string{"cookie", "oidc-auth", "user-agent", "x-api-key", "x-workspace-id"}

// Identity is a user, and the workspace that the request is about.
type Identity struct {
	UserID string
	// WorkspaceID is empty for the user's own data.
	WorkspaceID string
}

// Workspace is the workspace for a query, where the user's own data has none.
func (i Identity) Workspace() *string {
	if i.WorkspaceID == "" {
		return nil
	}
	return &i.WorkspaceID
}

type key struct{}

// With says who sent a request, for Of.
func With(ctx context.Context, who Identity) context.Context {
	return context.WithValue(ctx, key{}, who)
}

// Of returns who sent the request. It panics outside of one that Interceptor has
// let through, because a query without a user must not run.
func Of(ctx context.Context) Identity {
	who, ok := ctx.Value(key{}).(Identity)
	if !ok || who.UserID == "" {
		panic("nobody has checked who sent this request")
	}
	return who
}

// Interceptor refuses every request whose sender is not known.
type Interceptor struct {
	host apiv1connect.HostServiceClient
}

// New asks HostService at the port for internal calls of the main server. The
// token is the one it knows this service by.
func New(url, token string) *Interceptor {
	transport := shutdown.Transport()
	// Every request asks, and most of them at the same address.
	transport.MaxIdleConnsPerHost = 32
	authorize := connect.UnaryInterceptorFunc(func(next connect.UnaryFunc) connect.UnaryFunc {
		return func(ctx context.Context, r connect.AnyRequest) (connect.AnyResponse, error) {
			r.Header().Set("Authorization", "Bearer "+token)
			return next(ctx, r)
		}
	})
	return &Interceptor{apiv1connect.NewHostServiceClient(
		&http.Client{Transport: transport, Timeout: timeout},
		strings.TrimSuffix(url, "/"),
		connect.WithInterceptors(authorize),
	)}
}

func (i *Interceptor) authenticate(ctx context.Context, procedure string, headers http.Header) (context.Context, error) {
	sent := map[string]string{}
	for _, name := range credentials {
		if values := headers.Values(name); name == "cookie" && len(values) > 0 {
			// HTTP/2 may split it.
			sent[name] = strings.Join(values, "; ")
		} else if len(values) > 0 {
			sent[name] = values[0]
		}
	}
	answer, err := i.host.Authenticate(ctx, &apiv1.AuthenticateRequest{Method: strings.TrimPrefix(procedure, "/"), Headers: sent})
	if err != nil {
		if ctx.Err() == nil {
			slog.ErrorContext(ctx, "the main server does not say who sent a request", "error", err)
		}
		// Never "unauthenticated", which would sign the user out.
		return nil, connect.NewError(connect.CodeUnavailable, errors.New("cannot check who you are right now, try again"))
	}
	if refusal := answer.GetRefusal(); refusal != nil {
		code := connect.CodePermissionDenied
		if err := code.UnmarshalText([]byte(refusal.Code)); err != nil {
			slog.ErrorContext(ctx, "the main server refuses a request with a code that is unknown", "code", refusal.Code)
		}
		refused := connect.NewError(code, errors.New(refusal.Message))
		for name, value := range refusal.Headers {
			refused.Meta().Set(name, value)
		}
		return nil, refused
	}
	who := Identity{UserID: answer.GetIdentity().GetUserId(), WorkspaceID: answer.GetIdentity().GetWorkspaceId()}
	if who.UserID == "" {
		return nil, connect.NewError(connect.CodeInternal, errors.New("the main server did not name a user"))
	}
	return With(ctx, who), nil
}

func (i *Interceptor) WrapUnary(next connect.UnaryFunc) connect.UnaryFunc {
	return func(ctx context.Context, r connect.AnyRequest) (connect.AnyResponse, error) {
		ctx, err := i.authenticate(ctx, r.Spec().Procedure, r.Header())
		if err != nil {
			return nil, err
		}
		return next(ctx, r)
	}
}

func (i *Interceptor) WrapStreamingClient(next connect.StreamingClientFunc) connect.StreamingClientFunc {
	return next
}

func (i *Interceptor) WrapStreamingHandler(next connect.StreamingHandlerFunc) connect.StreamingHandlerFunc {
	return func(ctx context.Context, conn connect.StreamingHandlerConn) error {
		ctx, err := i.authenticate(ctx, conn.Spec().Procedure, conn.RequestHeader())
		if err != nil {
			return err
		}
		return next(ctx, conn)
	}
}
