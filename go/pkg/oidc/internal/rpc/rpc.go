// Package rpc implements the internal API of the OIDC service.
package rpc

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"connectrpc.com/connect"

	"github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1/oidcv1connect"
	"github.com/lobehub/lobehub/go/pkg/caller"
	"github.com/lobehub/lobehub/go/pkg/oidc/business"
	"github.com/lobehub/lobehub/go/pkg/oidc/internal/apps"
	"github.com/lobehub/lobehub/go/pkg/oidc/internal/metrics"
	"github.com/lobehub/lobehub/go/pkg/oidc/internal/website"
	"github.com/lobehub/lobehub/go/pkg/oidc/provider"
	"github.com/lobehub/lobehub/go/pkg/oidc/store"
	"github.com/lobehub/lobehub/go/pkg/oidc/tokens"
)

// Mount adds the services to a mux that has identified the caller.
func Mount(mux *http.ServeMux, state *store.Store, oidc *provider.Provider, config provider.Config, registry *tokens.Registry, cookie website.Cookie, usage func(context.Context, business.Usage), options ...connect.HandlerOption) {
	options = append(options, connect.WithInterceptors(unexpected()))
	mux.Handle(oidcv1connect.NewTokenServiceHandler(&tokenService{oidc: oidc, registry: registry, usage: usage}, options...))
	// They act for any user the caller names, so only the main service may.
	trusted := append([]connect.HandlerOption{connect.WithInterceptors(caller.Only(caller.MainService))}, options...)
	mux.Handle(oidcv1connect.NewClientServiceHandler(&clients{
		apps: apps.New(state, config.Vault, config.Deployment.PublicURL != nil), registrations: config.Flags.Registration,
	}, trusted...))
	mux.Handle(oidcv1connect.NewGrantServiceHandler(&grants{store: state}, trusted...))
	mux.Handle(oidcv1connect.NewInteractionServiceHandler(&interactions{oidc: oidc}, trusted...))
	// The one service besides the main one that browsers ask.
	mux.Handle(oidcv1connect.NewSessionServiceHandler(&sessions{cookie: cookie, store: state}, append([]connect.HandlerOption{connect.WithInterceptors(caller.Only(caller.APIService))}, options...)...))
}

// unexpected turns an error of the database or of the main service into one
// that callers can retry, without telling them more.
func unexpected() connect.Interceptor {
	return connect.UnaryInterceptorFunc(func(next connect.UnaryFunc) connect.UnaryFunc {
		return func(ctx context.Context, r connect.AnyRequest) (connect.AnyResponse, error) {
			metrics.Route(ctx, r.Spec().Procedure)
			answer, err := next(ctx, r)
			if err == nil {
				return answer, nil
			}
			if known := (refusal{}); errors.As(err, &known) {
				return nil, known.answer
			}
			slog.ErrorContext(ctx, "call failed", "procedure", r.Spec().Procedure, "caller", caller.Name(ctx), "cause", err)
			return nil, connect.NewError(connect.CodeUnavailable, errors.New("the service cannot answer right now"))
		}
	})
}

// refusal is an error that was written for the caller. Every other one can name
// tables and addresses, also when it is an error of Connect.
type refusal struct{ answer *connect.Error }

func (r refusal) Error() string { return r.answer.Error() }

func refuse(code connect.Code, err error) error {
	return refusal{connect.NewError(code, err)}
}

func notFound(what string) error {
	return refuse(connect.CodeNotFound, errors.New(what+" not found"))
}

func invalid(what string) error {
	return refuse(connect.CodeInvalidArgument, errors.New(what))
}
