// Package rpc implements the internal API of the OIDC service.
package rpc

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"connectrpc.com/connect"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/caller"
	"github.com/lobehub/lobehub/go/gen/lobehub/oidc/v1/oidcv1connect"
	"github.com/lobehub/lobehub/go/oidc/apps"
	"github.com/lobehub/lobehub/go/oidc/provider"
	"github.com/lobehub/lobehub/go/oidc/store"
	"github.com/lobehub/lobehub/go/oidc/tokens"
)

// Mount adds the services to a mux that has identified the caller.
func Mount(mux *http.ServeMux, state *store.Store, oidc *provider.Provider, config provider.Config, registry *tokens.Registry, usage func(context.Context, business.Usage), options ...connect.HandlerOption) {
	options = append(options, connect.WithInterceptors(unexpected()))
	mux.Handle(oidcv1connect.NewTokenServiceHandler(&tokenService{oidc: oidc, registry: registry, usage: usage}, options...))
	// They act for any user the caller names, so only the main service may.
	trusted := append(options, connect.WithInterceptors(caller.Only(caller.MainService)))
	mux.Handle(oidcv1connect.NewClientServiceHandler(&clients{
		apps: apps.New(state, config.Vault), registrations: config.Flags.Registration,
	}, trusted...))
	mux.Handle(oidcv1connect.NewGrantServiceHandler(&grants{store: state}, trusted...))
	mux.Handle(oidcv1connect.NewInteractionServiceHandler(&interactions{oidc: oidc}, trusted...))
}

// unexpected turns an error of the database or of the main service into one
// that callers can retry, without telling them more.
func unexpected() connect.Interceptor {
	return connect.UnaryInterceptorFunc(func(next connect.UnaryFunc) connect.UnaryFunc {
		return func(ctx context.Context, r connect.AnyRequest) (connect.AnyResponse, error) {
			answer, err := next(ctx, r)
			var known *connect.Error
			// An error of the main service must not pass as one of this service.
			if err == nil || errors.As(err, &known) && !connect.IsWireError(err) {
				return answer, err
			}
			slog.ErrorContext(ctx, "call failed", "procedure", r.Spec().Procedure, "caller", caller.Name(ctx), "cause", err)
			return nil, connect.NewError(connect.CodeUnavailable, errors.New("the service cannot answer right now"))
		}
	})
}

func notFound(what string) error {
	return connect.NewError(connect.CodeNotFound, errors.New(what+" not found"))
}

func invalid(what string) error {
	return connect.NewError(connect.CodeInvalidArgument, errors.New(what))
}
