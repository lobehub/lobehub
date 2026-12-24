// Package hello is the example service. A real service replaces it.
package hello

import (
	"context"
	"errors"
	"log/slog"

	"connectrpc.com/connect"

	"github.com/lobehub/lobehub/go/business"
	"github.com/lobehub/lobehub/go/caller"
	hellov1alpha1 "github.com/lobehub/lobehub/go/gen/lobehub/hello/v1alpha1"
	"github.com/lobehub/lobehub/go/hello/store/db"
)

type Service struct {
	DB    db.DBTX
	Slots business.Slots
}

func (s *Service) SayHello(ctx context.Context, req *hellov1alpha1.SayHelloRequest) (*hellov1alpha1.SayHelloResponse, error) {
	if req.GetName() == "" {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("name is empty"))
	}
	count, err := db.New(s.DB).CountUsers(ctx)
	if err != nil {
		// The cause names tables and hosts, which a caller has no use for.
		slog.ErrorContext(ctx, "count users", "error", err)
		return nil, connect.NewError(connect.CodeUnavailable, errors.New("the database did not answer"))
	}
	message, err := s.Slots.Greeting(ctx, req.GetName())
	if err != nil {
		slog.ErrorContext(ctx, "greeting", "error", err)
		return nil, connect.NewError(connect.CodeInternal, errors.New("the greeting failed"))
	}
	return &hellov1alpha1.SayHelloResponse{Message: message, Caller: caller.Name(ctx), UserCount: count}, nil
}
